# Plan: Attention: a Stuck item for each stuck terminal, with a way into that session

**Specification**: [codev/specs/2294-attention-a-stuck-item-for-eac.md](../specs/2294-attention-a-stuck-item-for-eac.md)

## Executive Summary

The plan follows the spec's Approach 1. Tower judges each terminal in one place, on read. The state
word, the "STUCK" notice and the new item all call that judgment. Items travel with the reads that
already carry requests. The landing page opens a session with the component it already uses for the
Machine Manager.

The server comes first, so that every later phase shows real records:

1. the judgment, with the words and the screen's time;
2. the reads that carry it;
3. the rule that ends an answered ask, which corrects the state word (#1851);
4. the shared view, the workspace's page and the Cockpit;
5. the landing page's items and counts;
6. the session opened in place;
7. the browser proof and the remaining documents.

No database change, no migration, no new route, no new dependency, and nothing new to package: the shared
view already ships as source in the `workspace-views` folder, and the landing page is already its own
bundle.

**Two branches this builds on.**

- **#2290** corrects the box reading that phase 3 uses. Phase 3 starts from `main` with #2290 merged. If
  it has not merged by then, its branch is merged into this one, and this pull request waits for it.
- **#2295** introduces the words "N waiting · N responding" and changes the labels that phases 4 and 5
  change. Those phases start from `main` with #2295 merged, or else with its branch merged in, on the
  same terms.

Phases 1 and 2 need neither.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "stuck_judgment", "title": "One judgment for the state word, the notice and the item"},
    {"id": "stuck_reads", "title": "Stuck terminals in Tower's reads"},
    {"id": "answered_asks", "title": "An answered ask stops counting"},
    {"id": "shared_view", "title": "The Stuck group in the shared view, the workspace page and the Cockpit"},
    {"id": "landing_items", "title": "Stuck items and counts on the landing page"},
    {"id": "landing_session", "title": "The session opened in place on the landing page"},
    {"id": "browser_proof", "title": "Browser proof, screenshots and documents"}
  ]
}
```

## Phase Breakdown

Paths are from the repository root. `AF` stands for `packages/codev/src/agent-farm`.

### Phase 1: One judgment for the state word, the notice and the item

**Dependencies**: None

#### Objective

One function in Tower says of a terminal "not stuck", or gives a record: cause, time, words. The served
state and the notice use it, so they cannot disagree with the item that later phases show.

#### Files to Create / Modify

- `packages/types/src/stuck.ts` (new), `packages/types/src/index.ts`: the wire shape `StuckTerminal` as
  the spec's table has it, `STUCK_ID_PREFIX` and `isStuckId`.
- `packages/types/type-tests/stuck.type-test.ts` (new): the shape, and `cause` as an open set.
- `packages/sdk/src/hold-verdict.ts`: `NO_INPUT_BOX_WORDS` and `OLD_SESSION_PROCESS_WORDS` are each built
  from two exported parts, what Tower found and what to do, whose join is today's text.
- `packages/sdk/src/__tests__/hold-verdict.test.ts`: the join equals the text as it is today.
- `AF/servers/held-words.ts` (new): the notice's words, moved out of `mailbox-wiring.ts`
  (`formatOwnerNoticeBody`, `noSessionNoticeBody`, `othersAtScreenWords`, and the types they take). Each
  branch is split into its heading, its explanation and its remedy, so the item reads the last two. It
  also holds the one rule "is this hold one Tower words as STUCK", which takes over the architect's test
  now inside `escalateHeldToOwner`.
- `AF/servers/mailbox-wiring.ts`: imports and re-exports those names, so every existing importer and test
  stands; `escalateHeldToOwner` asks the shared rule.
- `AF/servers/mailbox-delivery.ts`: the drainer exposes its reporting time (private today).
- `AF/servers/stuck.ts` (new): the judgment, and `stuckInWorkspace` and `stuckTerminals`.
- `AF/servers/recognised-screen.ts`: `withRecognisedScreen` takes the remembered time.
- `AF/servers/live-agents.ts`: the served state comes from the judgment. `servedScreen` moves to `stuck.ts`.
- `AF/__tests__/stuck-judgment.test.ts` and `AF/__tests__/stuck-words.test.ts` (new).

#### Deliverables

- [ ] **The judgment.** From what Tower holds about one agent (its session if it has one, its reported
      state, whether it is finished or at a gate, its held messages) it returns the served state and the
      record or null. Causes are tried in the spec's order: `screen`, `no-input-box`, `asks`,
      `messages-held`. In this phase an ask counts as it does today, except `other`, which makes no
      record.
- [ ] **The exclusions** of the spec's section 1: an exited terminal can only be `messages-held`; a gate
      hides `asks` alone; shells are judged for `messages-held` alone; the Machine Manager for
      everything but that.
- [ ] **`stuckInWorkspace` and `stuckTerminals`**: the records of one workspace, and of all running
      workspaces with the Machine Manager. Each makes one `findStarvingAgents` query. They leave out
      finished builders. A workspace's builders are read from disk only when one of them has a cause,
      with the same `listWorkspaceBuilders` call and held PR states as the machine's agents read. Both
      take no request and no page, so #2296 can call them on a timer.
- [ ] **The state word needs no message query.** `messages-held` never changes it, and "no input box" is
      known from the drainer's memory. So the judgment has two steps: the screen and the report, which
      `liveArchitects` and `applyLiveAgentFacts` call for each agent, and then the held messages, gathered
      once per read and passed in, which only the reads that return records do.
- [ ] **A screen's memory.** Per session, in memory, in a `WeakMap`, so it goes with the session: which
      screen it shows and since when. The first reading takes the time of the last output. The same
      screen keeps its time.
  - While output is unparsed, the remembered screen stands, so an item does not blink out.
  - "No input box" ends at once when the messages are gone. Otherwise a remembered screen ends at a whole
    frame without it (the cursor shown, `isWholeFrame`), or at two parsed readings without it
    at least 1 s apart. So a half-drawn redraw neither drops the item nor
    restarts its age.
- [ ] **Words.** `why` and `action` carry no age and no count, so the document's `version` is steady. The
      notice's text does not change by one character.
- [ ] Tests for this phase.

Nothing is written to disk or to the database. What is lost in a Tower restart is the screen's memory;
the spec states that limit.

#### Acceptance Criteria

- [ ] SC8, SC5, SC16, SC17 and SC13 at the level of the judgment (tests below).
- [ ] `air-1477-owner-escalation-wiring`, `mailbox-owner-notice`, `bugfix-2214-no-input-box`,
      `bugfix-2286-dialog-trailing-line`, `bugfix-2146-account-dialog`, `bugfix-2182-stopped-builder-notice`,
      `bugfix-1897-old-session-process-notice`, `spec-2041-mailbox-machine-scope` and
      `send-delivery` pass **unmodified**.
- [ ] Build and type checks pass.

#### Test Plan

Harness: a real `SessionScreen` fed the recorded screens in `AF/__tests__/fixtures/{dialogs,first-run,gate}`,
a scratch SQLite database in a temporary directory as the mailbox tests make one, a fake clock and a fake
terminal manager. No Tower, no home directory, no process.

- `stuck-judgment.test.ts`
  - **SC8, a table**: every cause and every exclusion, for an architect, a builder, a shell and the
    Machine Manager. Each row asserts the served state, whether a STUCK notice is sent (through the real
    `escalateHeldToOwner`), the record and the item, and the four rules of SC8 over all rows.
  - Scenarios 5, 6, 7 (drafts; the front door; stopped and ended builders), 8 (gates, finished, exited),
    9 (cause changes: one `id`, words and time follow the cause), 14.
  - **SC13**: Claude Code's own `Stop` and idle-notification payloads go through the real reporter's
    mapping (`AF/utils/lifecycle-reporter.ts`) into a real store, over a recorded empty box: no record.
  - **SC16**: the first reading an hour after the last output says an hour; a redraw fed whole, fed in
    pieces, and a resize keep it; another dialog gets its own time; a closed session leaves nothing.
  - **SC17**: a finished builder at a dialog has a record for its state word and no item.
- `stuck-words.test.ts`: **SC5** on every cause. A recognised screen's `action` says what its choices do.
  For every other cause the test makes the same assertion about keys as #2286's test. `why` and `action`
  do not change as time passes or as more messages are held.

### Phase 2: Stuck terminals in Tower's reads

**Dependencies**: Phase 1

#### Objective

The three reads the pages already make carry the records, in optional fields.

#### Files to Create / Modify

- `packages/types/src/api.ts`: `DecisionsDocument.stuck?`, `OverviewData.stuck?`.
- `packages/types/src/machine-reads.ts`: `MachineDecisionsWorkspace.stuck?`,
  `MachineDecisionsReport.machineManagerStuck?`; `MachineDecisionsOpen` also omits `stuck`.
- `packages/types/type-tests/stuck.type-test.ts`: each read without its field still type-checks.
- `AF/servers/decisions/thread.ts`: lays the records over a document; `version` covers them.
- `AF/servers/decisions/routes.ts`: all four answers that carry a document carry `stuck`, so the group
  does not vanish after a ruling. The records come as a function passed beside the `ThreadReader`, not
  as a method of it: the machine read uses that reader once per workspace and must not query each time.
- `AF/servers/decisions/lint.ts`: an item whose id begins `stuck.` is reported.
- `AF/servers/machine-decisions.ts`: the records join this Tower's own read, where `withMachineThreads`
  does, and never a read for another Tower.
- `AF/servers/tower-routes.ts`: `handleMachineDecisions`, `handleOverview` (a running workspace only) and
  the decisions routes' wiring.
- `AF/__tests__/stuck-reads.test.ts` (new); `decisions-routes.test.ts`, `machine-decisions.test.ts`,
  `tower-routes.test.ts` and `decisions-lint.test.ts` gain cases.

#### Deliverables

- [ ] `document.stuck`, `workspaces[].stuck` (also with no decisions file, and not repeated in `open`),
      `machineManagerStuck`, and the overview's `stuck` number.
- [ ] The overview's number is judged for each request, beside `towerWorkspaceAttention` and outside the
      overview's cached build, so it never disagrees with the list read a moment later.
- [ ] `attention.waiting`, `openDecisions`, `/api/machine`, `/api/machine/agents` and `decisionsApi` are
      unchanged.
- [ ] The reserved prefix in the decisions file's check.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC15, SC12, and SC3 on the server's side.
- [ ] Records are in no read another Tower makes.

#### Test Plan

Harness: the existing route tests' in-process handlers over scratch directories and a scratch database.

- `stuck-reads.test.ts`
  - **SC15**: 40 terminals in four workspaces, several stuck. One machine read prepares the message
    store's query once and starts no process (spies on both). The same spies cover the other reads that
    serve a state word: one query more than today for the overview, none for `/api/state` and
    `/api/machine/agents`. The time of one read with 40 real
    `SessionScreen`s is measured and written in the pull request.
  - **SC3**: with a fake clock, a message reaches the reporting time and the next read has the item.
  - **SC12**: the decisions file's bytes and modification time are the same after every read.
  - `version` changes when an item appears, changes cause or clears, and not between two equal reads.
  - Scenario 11 on the server; a stopped workspace reads nothing.
- `peer-reads.test.ts` stays unmodified. One case is added to `machine-decisions.test.ts`: the read used
  for another Tower has no stuck fields.

### Phase 3: An answered ask stops counting

**Dependencies**: Phase 1; #2290

#### Objective

An agent past its permission prompt or question is served "working" or "idle", and its item goes. This
fixes #1851. Every doubt keeps the ask.

**Checked before starting.** #2290's fix and its three recorded screens must be on this branch:
`AF/__tests__/fixtures/panels/claude-2.1.346-{config-open,config-after-one-esc,rewind}-110x40.txt`. They
are on its branch today. They are drawn screens, not timed recordings, so no second real session is
needed. If its merge drops them, they are taken from its branch.

**If #2290 is much delayed**, the architect is asked whether to move this phase to a pull request of its
own. The rest works without it: an answered prompt's item would stay until the next report, as the state
word does today. That is the architect's decision, and the plan is to keep it here.

#### Files to Create / Modify

- `AF/servers/conversation/input/composer.ts`: one new exported reading beside `readBox`, which says the
  input box is back, is not back, or cannot be told. It is in this file because it uses the file's own
  `askDialogOn` and `panelOn`, with #2290's `cursorInBox` and `isWholeFrame`. `readBox` itself is not
  changed.
- `AF/servers/agent-state/store.ts`: an entry may hold "past its ask", with what to serve instead and
  since when. A method sets or takes it back for one report (`latestHookAt`) and emits
  `AGENT_STATE_CHANGED`. Any accepted report replaces the entry, so it starts clean.
- `AF/servers/agent-state/serve.ts`: serves the corrected activity, without `needsInput`.
- `AF/servers/conversation/stream.ts`: the conversation view's state event uses the same corrected
  activity, so its "waiting" card goes too.
- `AF/servers/stuck.ts`: takes the readings, only for an agent Tower identifies as Claude Code whose last
  report is an ask.
- `AF/servers/conversation/tower.ts`: the existing identification of a terminal's harness, for that.
- `packages/codev/scripts/claude-live-captures.mts`: a scenario `permission-refused`.
- `AF/servers/conversation/live/__tests__/captures/permission-refused.ptylog.gz` and its
  `.expected.json` (new, recorded).
- Tests: `AF/servers/agent-state/__tests__/{store,ask-past}.test.ts` (the second new),
  `AF/servers/conversation/input/__tests__/box-back.test.ts` (new),
  `AF/servers/conversation/__tests__/stream.test.ts`, `AF/__tests__/stuck-judgment.test.ts`.

#### Deliverables

- [ ] **The proof**, as the spec has it. A complete frame with the cursor shown, the input box on it,
      the cursor in the box or the box empty, and no dialog or panel footer at the end. It must be seen
      in two settled readings at least 1 s apart, with no settled reading against it between them.
      Readings in the first 5 s after the report do not count.
- [ ] **The doubts.** An unsettled reading is skipped and changes nothing. A settled reading that shows a
      dialog, a panel or no box starts the count again, and takes back an ask that was counted as past.
- [ ] **What is served after.** "Idle" when the box is empty and nothing works on the screen, else
      "working". Text in the box is no proof of idle.
- [ ] The refusal recording.
- [ ] Tests for this phase.

The proof is held in memory with the report. After a Tower restart there is no report and so no ask, as
the spec states. No timer is added: the readings are taken when a page or #2296 asks. With only VS Code
open, which reads on events, the word changes at its next read. The pull request says so.

**The recording.** It is the one real session the architect allowed. It runs once the build passes, only
when the one-minute load is under 30: the repository's capture script with `--only permission-refused`,
its scratch Tower with its own home and port, `--model haiku`, one prompt, the permission refused in its
dialog. The rows the script writes out are read in full before the file is committed. The run folder is
removed and nothing is left running.

#### Acceptance Criteria

- [ ] SC14 and SC4's 20 s for an ask.
- [ ] `interrupt-watch.test.ts`, `broadcast.test.ts`, `machine-scope.test.ts`,
      `AF/servers/__tests__/overview-agent-state.test.ts` and #2290's own tests pass unmodified.
- [ ] The render gate (`render-gate.ts`) and the delivery path (`mailbox-delivery.ts`'s passes) have no
      change in this phase.

#### Test Plan

Harness: `loadCapture` and `replayReadings`, which feed a recording's bytes at their recorded times into a
real `SessionScreen`.

- `box-back.test.ts`, **SC14** on recorded bytes, looked at after every recorded chunk:
  - `permission`: never "back" while the prompt is up; "back" after the approval.
  - `permission-refused`: never "back" while the prompt is up; "back" at the empty box after the refusal.
  - #2290's recorded screens of open panels, fed as output: never "back", with the echoed command above
    them.
  - the recordings cut at every byte around the prompt's drawing and closing: no half frame is "back".
- `ask-past.test.ts`, with a fake clock: the 5 s, the 1 s, the two readings, an unsettled reading between
  them, a prompt drawn late, a prompt seen again, a second identical report, a new report, a question, a
  terminal that is not Claude Code, the Machine Manager's store, and the one change event for each turn.
- `stuck-judgment.test.ts`: SC8's table gains the rows for a past ask. SC4: two reads 2 s apart after the
  recorded approval clear the item, and so do two reads 5 s apart.
- `stream.test.ts`: the state event changes when the ask is past.

### Phase 4: The Stuck group in the shared view, the workspace page and the Cockpit

**Dependencies**: Phase 2; #2295

#### Objective

A workspace's own Attention tab lists its stuck terminals first, each with Open, and the numbers beside
Attention say "2 stuck". A host that does not know of any of this is unaffected.

#### Files to Create / Modify

- `packages/workspace-views/src/host.ts`: optional `openSession(terminal: StuckTerminal)`. The host gets
  the whole record, so each can use what it needs: the workspace's page its `tabId`, the landing page its
  `terminalId` and `harness`, and an embedding page whichever it has.
- `packages/workspace-views/src/components/decisions/StuckCard.tsx` (new),
  `components/DecisionsView.tsx`, `components/decisions/counts.ts` (from #2295), `index.ts`,
  `styles.css`.
- `packages/workspace-views/src/__tests__/DecisionsView.stuck.test.tsx` (new), and the counts' test.
- `apps/web/src/lib/decisionsHost.ts`, `components/App.tsx` (Open selects the record's `tabId` through the
  existing `selectTab`), `hooks/useTabs.ts`, `components/TabBar.tsx`, `index.css`.
- `apps/web/__tests__/`: `App.decisions-tab`, `useTabs.decisions`, `TabBar`, `createDecisionsHost`,
  `DecisionsView.dashboard-host`.
- `apps/vscode/src/views/cockpit.ts`, `apps/vscode/src/__tests__/cockpit-provider.test.ts`,
  `apps/vscode/README.md`. The VS Code host does not implement `openSession`.
- `docs/workspace-views.md`: the field, the group, the action and the theme tokens it uses.
- `packages/codev/scripts/verify-workspace-views.mjs`, which CI runs on the packed tarball: its sample host
  stays without the action, and a second one with it is type-checked.
- `packages/workspace-views/src/components/decisions/itemId.ts` and `__tests__/decisions-api.test.ts`: the
  reserved prefix, held to the wire types' one as `request.` is.

#### Deliverables

- [ ] The group: first, with its count, oldest first; absent when empty. "Nothing needs your attention."
      only when it is empty too.
- [ ] The card: agent, why, age, what to do, the number of held messages, and Open when the host can open
      a session and the terminal is live. It has no other control. All text is drawn as text.
- [ ] "N waiting · N stuck · N responding" from #2295's one place for those words, without the zeros.
- [ ] Open on the workspace's page, on a phone and on a wide screen (an architect in its pane).
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC11, SC10 for these surfaces, SC1's third page, and SC6's second sentence.
- [ ] Existing tests of the shared view pass unmodified.

#### Test Plan

Harness: the packages' existing jsdom suites with fake hosts; `pnpm check-types` covers the tests too.

- `DecisionsView.stuck.test.tsx`: order, ages, the empty message, every field, an unknown `cause`, a
  `why` containing markup shown as text, a null `terminalId`, a host with no `openSession`, and a
  document with no `stuck`. **SC11**'s type half: a host typed as today's, without the action, and a
  document without the field, compile.
- `App.decisions-tab.test.tsx`: Open selects the right tab, for a builder on a phone and an architect on
  a wide screen.
- `cockpit-provider.test.ts`, `TabBar.test.tsx`, `useTabs.decisions.test.ts`: the numbers, zero and not.

### Phase 5: Stuck items and counts on the landing page

**Dependencies**: Phases 2 and 4; #2295

#### Objective

The landing page lists every stuck terminal of the machine, in Attention and in the Overview. "N asking"
is gone, and the number beside Attention stays current on every tab.

#### Files to Create / Modify

- `apps/web/src/machine/`: `DecisionsPanel.tsx`, `decisionsList.ts`, `overview.ts`, `OverviewView.tsx`,
  `MachineView.tsx`, `MachineTreeView.tsx`, `machineTree.ts`, `machineInput.ts`, `machineReads.ts`,
  `reportShapes.ts`, `machine.css`. `machineExpansion.ts` and `machineOrder.ts` keep reading `asking`
  (an asking agent still opens its row and sorts first); only their comments may change.
- `packages/codev/templates/tower.html`: the Workspaces label's count, its `countKind` and the
  `machine-tab-count--asking` styles go.
- `apps/web/src/pane/paneApi.tsx`, `pane/MachinePane.tsx` and `tower.html`: the page shows the Machine
  Manager's pane when asked: the pane switch at phone width (`showNarrowPane`), and the Machine Manager
  chosen when a machine shell is. `paneApi` checks the page's host for the methods it needs; the page and
  the bundle come from one build, so the new one can be required there.
- `apps/web/__tests__/machine/`: `DecisionsPanel`, `MachineView` (which covers the Overview as drawn),
  `MachineTreeView`, `decisionsList`, `machineTree`, `machineReads`, `overview`, `reportShapes`,
  `fixtures.ts`; `apps/web/__tests__/MachinePane.test.tsx`.
- `AF/__tests__/spec-2045-tower-page.test.ts` and `AF/__tests__/e2e/spec-2045-machine-view.test.ts`, which
  expect "N asking", and a comment in `AF/__tests__/e2e/machine-manager-page.ts`. The state word and the
  order of asking agents, which the second also checks, stay as they are.
- `codev/resources/testing-guide.md`: its example names the label "Workspaces 1 asking".

#### Deliverables

- [ ] The Stuck group over all running workspaces, first; the workspace filter applies; the Machine
      Manager's item under "All" only. The same card as phase 4. Each item has a row key,
      `<workspace>:<id>`, that the page's existing `reveal` finds.
- [ ] The Overview's Attention block: stuck before decisions, five lines, "and N more". Its separate
      list of asking agents goes.
- [ ] "N asking" removed from the tab, the rows and the Overview's table. The state words stay.
- [ ] The numbers on the tab, the block's heading, the panel's heading and the workspace menu.
- [ ] The decisions are read every 2 s on these two tabs, as today. On the page's other tabs they are
      read every 15 s, and every 5 s while the last answer held a stuck terminal. Two causes need two
      readings to clear (a screen that ends on a half frame, and an answered ask), so 15 s between them
      would break SC4's 20 s; with 5 s the worst case is about 15 s. Nothing is read while the page is
      hidden, and it reads at once when it is shown again. The read's existing "next read depends on the
      answer" option carries this. With that, the rule that chooses
      between two sources for the count (#2250) keeps working. It is simplified only if the tests show
      one source is enough.
- [ ] An older Tower's report, without the fields, is accepted.
- [ ] Open is present in this phase for the Machine Manager only (its existing pane). For the rest it
      comes with phase 6; until then the existing link to the workspace's page stands.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC9, SC10 for the landing page, SC4's other tabs, and scenarios 10, 11 and 14.

#### Test Plan

Harness: the existing jsdom suites with injected fetch, timers and visibility.

- `machineReads.test.ts`: the two rates, the page hidden, shown again, the tab changed. It counts the
  requests in a simulated minute on each tab: 30 on these two as today; on the others, where there were
  none, 4 with nothing stuck and 12 with something stuck; 0 while hidden. **SC4** there: with answers that
  clear only at the second read, the number is gone within 20 s.
- `decisionsList.test.ts`, `DecisionsPanel.test.tsx`: order, filter, "All" only, the numbers equal to the
  rows drawn (**SC10**).
- `overview.test.ts`, `MachineView.test.tsx`: the five lines with stuck first; no asking list (**SC9**); the
  Machine Manager's item under "All", and its Open.
- `machineTree.test.ts`, `MachineTreeView.test.tsx`: no chip, the state word, the order and the expansion
  as before.
- `reportShapes.test.ts`: reports with, without and with a malformed field.

### Phase 6: The session opened in place on the landing page

**Dependencies**: Phase 5

#### Objective

One press on Open shows that agent's live session in the Attention tab, and the person answers it there.

#### Files to Create / Modify

- `apps/web/src/machine/StuckSession.tsx` (new): the header and the session; `DecisionsPanel.tsx` and
  `MachineView.tsx` (shown in place of the list, which stays mounted); `machine.css`.
- `apps/web/src/components/AgentPane.tsx`: an optional workspace, for a page that is not that
  workspace's own. Absent, everything is as today.
- `apps/web/src/conversation/{api,streams,storage}.ts` and `ConversationView.tsx`: the stream's and the
  earlier entries' URLs take the workspace's base. The page's feeds are kept by terminal, as today,
  and each remembers its base.
- The base is the one the landing page already rules decisions through, `dashboardBase` in
  `apps/web/src/machine/targets.ts`: relative to the page, so a path prefix is kept.
- `apps/web/src/components/Terminal.tsx` is used as it is. Its image paste uploads to the page's own
  route, so it is off here, as in the Machine Manager's pane, unless the same base serves it.
- `apps/web/src/pane/paneApi.tsx`, `pane/main.tsx`: hand the view the conversation view's setting that
  the bundle already holds.
- Tests: `apps/web/__tests__/machine/StuckSession.test.tsx` (new), `AgentPane.test.tsx`,
  `MachineManagerPane.test.tsx`, `apps/web/__tests__/conversation/` (streams and api),
  `api-url-resolution.test.ts`.

#### Deliverables

- [ ] Open on every item with a live terminal. The terminal shows first, whatever the person last chose
      for that agent elsewhere; the conversation view is one press away for a Claude Code agent. A choice
      made here is not remembered.
- [ ] The header: a way back, the workspace and the agent, and the reason, or that it is no longer stuck,
      or that the session has ended or been replaced. Nothing closes or reopens by itself.
- [ ] Going back: the list with its drafts and its scroll position. The terminal's connection is closed
      on going back, so the page stops holding the agent's terminal size.
- [ ] The terminal and the conversation both use the workspace's own routes. Tower decides what a
      connection may do from its route, so typing from the conversation view works as it does on the
      workspace's page.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC6, SC7, and scenarios 13 and 16, at component level here and in a browser in phase 7.
- [ ] The landing page's bundle size before and after is measured and written in the pull request. It
      already contains the terminal and the conversation view, so only a small growth is expected.

#### Test Plan

Harness: the existing jsdom suites, whose `Terminal` is a stand-in, and the stream manager's injected
`fetch`.

- `StuckSession.test.tsx`: opens on the terminal with a remembered "conversation" choice present; no Open
  without a terminal; the header through "cleared", "ended" and "replaced"; back keeps a half-written
  draft and the scroll position; the connection is closed on back.
- `conversation/` tests: with a workspace's base every URL is under it, at `/` and under a prefix;
  without one every URL is as today.
- `AgentPane.test.tsx`: existing cases unmodified; with a workspace, its remembered key is not written.

### Phase 7: Browser proof, screenshots and documents

**Dependencies**: Phases 1 to 6

#### Objective

The spec's promises are shown in a real browser against a real Tower on a scratch home, and the documents
say what changed.

#### Files to Create / Modify

- `AF/__tests__/e2e/spec-2294-stuck.test.ts` (new), run by `playwright.conversation.config.ts`: its Tower
  has its own port, state, sockets and home, no Machine Manager, stand-in agents and the path-prefix
  stand-in. `packages/codev/playwright.config.ts` (`CONVERSATION_SUITE`, which also keeps the suite out
  of the default run). The workflow runs that config already, so no workflow change.
- `AF/__tests__/e2e/claude-stand-in.ts`, `conversation-input-driver.ts`: a command that shows a panel with
  no input box, drawn from #2290's recording. The account and permission dialogs exist.
- `AF/__tests__/e2e/conversation-tower-driver.ts`: its `Workspace` can be made with a decisions file (an
  invented one, in the scratch workspace), so the Attention tab exists, and with the stand-in as its
  architect, as the input suite already has it. No third Tower: the config's main one serves the landing
  page too, and `conversation-towers.ts` is unchanged.
- `codev/reviews/2294-attention-a-stuck-item-for-eac/`: screenshots, phone width first.
- `codev/resources/decision-protocol.md` and `codev-skeleton/resources/decision-protocol.md`: the
  reserved prefix beside `request.`, and that a Stuck item is Tower's and never written in the file.
  `AF/__tests__/decision-protocol-doc.test.ts` holds the two copies.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`: the
  Attention section.
- `codev/resources/arch.md`: the judgment and who reads it.
- `codev/state/aspir-2294_thread.md`.

#### Deliverables

- [ ] The browser suite, green on a local scratch Tower and in the dashboard workflow on this branch.
- [ ] Screenshots: the landing page's Attention tab with two items; the session open on a dialog; "no
      longer stuck"; the Overview; a workspace's own tab; the Workspaces tab without its count.
- [ ] The documents above.

#### Acceptance Criteria

- [ ] SC18 and, in a browser, SC1, SC2, SC4, SC6, SC7, SC9.
- [ ] All packages' tests, type checks and builds pass. The review then maps all 18 criteria to the test
      that proves each.

#### Test Plan

`spec-2294-stuck.test.ts`, phone width first, then wide:

- SC1 and SC4: a stand-in draws the account dialog; the item is on the landing page's two tabs and the
  workspace's tab within 5 s, and gone within 5 s of the dialog closing.
- SC4 for an ask: a reported permission and its dialog, then the dialog closed with the turn running on
  and no further report; the item goes within 20 s.
- SC2: a panel with one message held; the item within 25 s; gone when the box returns and the message
  is delivered.
- SC6 and SC7: Open, a key typed there is in the stand-in's own record of keys, back to a half-written
  draft and the same scroll position. The same through the path prefix, with both views.
- The existing one-size-holder rule, with the workspace's page open on the same terminal.
- SC9: a dialog up, the Workspaces tab has no number and "N waiting on you" is unchanged.

Local browser and build runs start only when the one-minute load is under 30. The browsers in the local
Playwright cache are used; nothing is downloaded. If the version this repository resolves is not among
them, the workflow's run is the proof. After the last run nothing of this worktree or its scratch
directories is left running.

## Where each criterion is proved

| Criterion | Decisive test | Phase |
|---|---|---|
| SC1 | `spec-2294-stuck.test.ts` | 7 |
| SC2 | `spec-2294-stuck.test.ts` | 7 |
| SC3 | `stuck-reads.test.ts` | 2 |
| SC4 | `spec-2294-stuck.test.ts`; the other tabs in `machineReads.test.ts` | 7, 5 |
| SC5 | `stuck-words.test.ts` | 1 |
| SC6, SC7 | `spec-2294-stuck.test.ts`; `StuckSession.test.tsx` | 7, 6 |
| SC8 | `stuck-judgment.test.ts` | 1, 3 |
| SC9 | `spec-2294-stuck.test.ts`; `overview.test.ts`, `machineTree.test.ts` | 7, 5 |
| SC10 | `DecisionsPanel.test.tsx`, `DecisionsView.stuck.test.tsx`, `cockpit-provider.test.ts` | 5, 4 |
| SC11 | `DecisionsView.stuck.test.tsx`, `stuck.type-test.ts` | 4, 2 |
| SC12 | `stuck-reads.test.ts` | 2 |
| SC13 | `stuck-judgment.test.ts` | 1 |
| SC14 | `box-back.test.ts`, `ask-past.test.ts` | 3 |
| SC15 | `stuck-reads.test.ts` | 2 |
| SC16, SC17 | `stuck-judgment.test.ts` | 1 |
| SC18 | `spec-2294-stuck.test.ts` and the review's screenshots | 7 |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Moving the notice's words changes a notice | Low | High | The text is moved, not rewritten; nine existing test files pass unmodified |
| `stuck.ts` and `mailbox-wiring.ts` import each other | Medium | Low | The shared words and rule are in `held-words.ts`, which imports neither of them (only the sdk's words, and a type from `recognised-screen.ts`) |
| #2290 or #2295 changes before it merges | Medium | Medium | Phases 1 and 2 need neither; phases 3 to 5 start from the merged work, or from its branch, and main is merged again before the pull request |
| #2299 and #2296 change the same page or read at the same time | Medium | Low | Stuck is the first group and a separate component; ids and the function are fixed in the spec |
| An ask is taken for past while its prompt is up | Low | High | Phase 3's proof and SC14's recordings, cut at every byte |
| A workspace's stuck builder makes each 2 s read go to disk | Medium | Low | Only while a builder has a cause, and only for that workspace; the time is measured in phase 2 |
| A busy machine makes the browser suite slow or late | High | Medium | Runs wait for a load under 30; the suite also runs in the workflow, where the time limits are judged |
| Platform differences | Low | Low | No process, path, shell or terminal code changes. The only server changes read memory and existing tables, so no Windows run is planned unless the review finds one is needed |

## Documentation Updates

- `docs/workspace-views.md` (phase 4), `apps/vscode/README.md` (phase 4), `codev/resources/testing-guide.md`
  (phase 5).
- `decision-protocol.md` and `commands/agent-farm.md`, each in `codev/` and `codev-skeleton/`, and
  `codev/resources/arch.md` (phase 7).
- Lessons, if any, go to the tier the review chooses.

The pull request lists: the optional fields, the host's action, the new exports and the reserved prefix;
"What a Stuck item does not catch"; #1851 as fixed; the box reading relied on and why #2290's fault cannot
fool it; that the refusal is a real recording and of which version of Claude Code; where this stands with
#2290, #2295, #2296 and #2299; and that it must not merge before #2290.
