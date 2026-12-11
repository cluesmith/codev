# Plan: The Attention tab

**Specification**: [codev/specs/2209-attention-tab-the-decisions-ta.md](../specs/2209-attention-tab-the-decisions-ta.md), approved 2026-12-11 with all five recommended choices

## Executive Summary

Six steps, each a commit, in one PR. Questions and answers come first, since they are the owner's
request; kinds, counts and the rename follow.

| Step | What works when it is done |
|---|---|
| 1. Questions and answers, in Tower | Tower records a question, sends it to the architect, takes the answer, and serves both |
| **2. Questions and answers, on the pages** | **The first step that works end to end on a phone: see an item, ask, get the answer on it, rule** |
| 3. Four kinds | Items can be a decision, a task, information or operational |
| 4. Groups and one count | Grouped by kind, a workspace menu, the same count everywhere |
| 5. The rename | Everything a person reads says Attention |
| 6. The instructions | The protocol, roles and skills teach architects the four kinds and the answer command |

**A look on a phone after step 2.** I start a scratch Tower with a sample file and send the architect
screenshots at 390 × 844 of each page. Trying it by hand needs a route from the phone to that Tower,
which the architect chooses. The same again after step 5, with everything in. I carry on meanwhile:
neither look is a gate.

**How the threads fit in.** Tower parses the hub's file exactly as now, then lays the recorded
questions and answers over the result just before sending it to a page. The file, its parser and the
write path for rulings do not learn about threads.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "threads_tower", "title": "Questions and answers, in Tower"},
    {"id": "threads_pages", "title": "Questions and answers, on the pages"},
    {"id": "kinds", "title": "Four kinds"},
    {"id": "groups_counts", "title": "Groups and one count"},
    {"id": "rename", "title": "The rename"},
    {"id": "instructions", "title": "The instructions, in both trees"}
  ]
}
```

## One question for the gate

**Should removing a workspace also remove its questions and answers?** The spec says nothing removes
them, so this plan does not. But `afx workspace remove` deletes Tower's other records of a workspace,
and a new one made at the same path starts again at `main-1`: its first item would then show the old
one's questions.

| Answer | What happens | Cost |
|---|---|---|
| **Yes (recommended)** | Removing a workspace removes its threads too | One line and one test in step 1; the old threads are gone, as its other records are |
| No | Threads stay, as the spec says | A workspace remade at the same path shows old questions on new items that share an id |

With no answer, I build what the spec says.

## Three small additions to the spec

1. **One more refusal, `unknown-kind`**, for a word given to an item whose kind is not one of the
   four.
2. **Each recorded question also carries `to`**, the architect it went to. The page says "Waiting for
   web's answer", and after web is removed the item's own `questionTo` would name someone else.
3. **One more route**, `GET …/api/decisions/thread?id=`, which `afx attention show` needs for an item
   that has left `## Open`.

## Common to every step

- **Paths** below are under `packages/codev/src/agent-farm/` unless they start with `packages/`,
  `apps/` or `codev`. Tests are in that folder's `__tests__/`.
- **Main first.** Step 1 begins by merging `origin/main`; I merge again before the PR.
- **Tests never reach the live Tower.** Unit tests use temporary folders. Every Tower a test starts
  has its own port, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`, and runs stand-in architects,
  never a real agent.
- **Load.** No build or full suite while the one-minute load is above 30. During a step I run its own
  test files; the full suites run at the end of the step, where porch runs them.

## Phase Breakdown

### Phase 1: Questions and answers, in Tower

**Dependencies**: None

#### Objective

Tower records a question, sends it through the inbox, accepts the answer and serves both. It can be
used from the command line when this step is done. Two commits: the table and the thread module,
then the routes, the message and the commands.

#### Files to Create / Modify

| File | Change |
|---|---|
| `db/schema.ts`, `db/migrations.ts` | The new table, and the next database step |
| `db/attention-thread.ts` (new) | Every read and write of that table |
| `db/canonicalize-workspace-paths.ts` | The table joins those whose workspace path is respelled on Windows |
| `db/mailbox.ts` | The comment on who may call `enqueue` inside a transaction |
| `servers/decisions/thread.ts` (new) | Who a question goes to; the message; laying threads over a document |
| `servers/decisions/routes.ts` | Ask, answer and thread handlers; the overlay on every document returned |
| `servers/decisions/parse.ts` | A pasted question's time, converted as a heading's time is |
| `servers/tower-routes.ts` | The three routes; the notice function split into save and deliver |
| `servers/machine-decisions.ts` | The overlay for the Tower page's read |
| `utils/message-format.ts`, `packages/types/src/messaging.ts` | The header "USER via Attention tab", for questions and rulings alike, since one function writes both; quoting a question |
| `commands/attention.ts` (new), `cli.ts` | `afx attention answer` and `show` |
| `packages/types/src/api.ts`, `index.ts` | The new fields, requests and refusals |
| `packages/sdk/src/tower-client.ts` | The three calls |

#### How it works

- **The table**, `attention_thread`: workspace, item id, question number, question or answer, who it
  is to or from, the text, when, the request id, and the inbox message's id. Unique: a request id in a
  workspace; a question's number on an item; and an answer's question, architect and text together.
- **The database step takes the next number on `main`.** An existing test requires the numbers to run
  from 1 without a gap, so I use the next free number while building (29 until agent profiles merges,
  then 30) and correct it at the last merge of `main`.
- **Ask**, in order: read the request; answer a repeated request id; find the item under `## Open`
  and refuse what the spec refuses; pick the architect. Then one transaction saves the question and
  its inbox message. Tower replies with the document at once, and delivers the message after, as it
  does for a ruling, since confirming a delivery takes over a second.
- **The inbox call is last in that transaction**, because saving a message also counts as the owner's
  activity, which a rollback would not undo.
- **The message's copy of the question** has control characters removed, so it cannot break out of the
  paste, and `> ` before each line. The recorded text keeps the owner's words exactly.
- **The overlay never changes the cached parse.** Tower hands the same parsed object to several
  readers, so the overlay builds new items. It copies each item's `fingerprint` as it is: that is
  the hash of the item's text in the file, and a ruling half typed is checked against it.
- **What became of a question's message** comes from its inbox row: delivered, held, dismissed, or
  gone after 30 days. A question is never sent with the key that lets a newer message replace it, so
  the inbox's fourth state, `superseded`, cannot occur; it would read as dismissed.
- **Another Tower's read keeps the plain parse.** It sends nothing new, and its paging compares the
  file's version, which must not move because an answer arrived.
- **The answer command** takes its name from the terminal. It refuses in a builder's, in the Machine
  Manager's, and in a plain shell, saying to run it from an architect's.

#### Deliverables

- [ ] Everything in the table above
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] S2 (through the command line), S13, S16; the Tower rows of S14
- [ ] Build and tests pass

#### Test Plan

| Test file | Covers |
|---|---|
| `attention-thread.test.ts` (new) | Numbers under repeated and concurrent asks; a repeated request id and a repeated answer; when saving the message fails, no question is left; records survive reopening the database |
| `decisions-ask.test.ts` (new) | Every refusal; a repeated request id before and after the item closes, and with other text; who gets the question (the id's architect, the hub, nobody); the file's bytes unchanged; the document's version moves on a question, an answer and a delivery; a message's own header, closing line and control characters inside a question; an inbox row cleared out after 30 days |
| `decisions-parse.test.ts` | Pasted questions' times |
| `tower-routes.test.ts`, `decisions-notice.test.ts` | Each route; a stopped workspace; a message held while its architect is away; the new header |
| `spec-2209-migration.test.ts` (new), `peer-storage-migration.test.ts`, `issue-2126-migration-v25.test.ts` | The database step, on an old and a new database; the two existing files pin the list of steps |
| `spec-1658-workspace-path-canonical.test.ts` | Windows paths |
| `machine-decisions.test.ts`, `peer-reads.test.ts` | The Tower page gets threads; another Tower does not |
| `packages/sdk/src/__tests__/tower-client.decisions.test.ts` | The three calls |
| `attention-cli.test.ts` (new) | Who may answer from which terminal; `show` for an open and a closed item |
| `attention.e2e.test.ts` (new) | S2 on a real Tower: a stand-in architect showing an empty input box, the question arriving at it through the real gate, the answer command run as a person would. It uses the harness of `send-integration.e2e.test.ts`. CI does not run that suite, so I run it here and say so in the PR |

---

### Phase 2: Questions and answers, on the pages

**Dependencies**: Phase 1

#### Objective

The owner asks and reads the answer on the item, on both web pages and in VS Code. **This is the
first step that works end to end on a phone.**

#### Files to Create / Modify

| File | Change |
|---|---|
| `packages/workspace-views/src/host.ts`, `index.ts` | An optional `ask`, so a page that does not offer it shows no box |
| `…/src/components/decisions/AskForm.tsx`, `Thread.tsx` (new) | The question box; the thread with its states |
| `…/src/components/decisions/DecisionCard.tsx` | The new order on the card; "Comment" for "Comment or question" |
| `…/src/components/decisions/rulingState.ts`, `HeldDrafts.tsx` | A typed question is kept as a typed ruling is, and held when its item goes |
| `…/src/styles.css` | The new parts, at phone width too |
| `apps/web/src/lib/api.ts`, `decisionsHost.ts` | Sending a question |
| `apps/web/src/machine/DecisionsPanel.tsx`, `decisionsList.ts`, `machine.css` | The box on the Tower page; "asked, waiting for web" or "answered" on an open item's collapsed row |
| `packages/sdk/src/hold-verdict.ts` | Why a question has not arrived, in words |
| `apps/vscode/src/workspace-views/messages.ts`, `decisions-panel.ts`, `decisions-bridge.ts`, `webview/decisions-host.ts` | The panel sends a question through the extension |

#### How it works

- **A request id belongs to the text.** It is made at the first press of Ask and reused on a retry;
  editing the text after a failure makes a new one. It comes from `crypto.getRandomValues`, because
  `crypto.randomUUID` does not exist on a page opened over plain HTTP, as a phone may.
- **Why a question has not arrived** is worded in `hold-verdict.ts`, where every surface's wording of
  a held message lives. No running terminal reads "web is not running"; every other reason reads as
  the held-messages list words it. Before the inbox has tried, the page says "Sending to web…".
- **No box, with the reason**, when Tower says nobody can be asked: the id is missing or shared, or
  no architect is registered.

#### Deliverables

- [ ] Everything in the table above
- [ ] Tests for this phase
- [ ] Screenshots at 390 × 844 and at desktop width, as files whose paths go to the architect. They
  show only the pages: no machine path, load or person's name. The same goes for step 5's

#### Acceptance Criteria

- [ ] S1, S3, S4, S15; the page rows of S14
- [ ] The VS Code panel asks and shows an answer
- [ ] Build and tests pass

#### Test Plan

| Test file | Covers |
|---|---|
| `packages/workspace-views/src/__tests__/DecisionsView.ask.test.tsx` (new) | Each state in the spec's table; two questions answered out of order; a retry's request id; an answer arriving during a half-typed ruling; a held question; no `ask` or no `questionTo`, no box; scripts and raw tags in both texts; the times of recorded and pasted entries in the viewer's zone, under two zones |
| `…/useDecisions.test.ts`, `decisionsPieces.test.tsx` | A new answer shows although the file is unchanged |
| `apps/web/__tests__/createDecisionsHost.test.ts`, `machine/` list tests | The request, built from the page's own path as a ruling's is; a collapsed row's words |
| `apps/vscode/src/__tests__/decisions-bridge.test.ts`, `decisions-panel.test.ts`, `workspace-views-messages.test.ts`; `webview/__tests__/decisions-host.test.ts` | The panel's path |
| `e2e/decisions-tab.test.ts`, `e2e/spec-2045-machine-view.test.ts` | S1, S3, S4 in a browser at both widths on each page; a dropped connection, then a retry: one question. Nothing on the page is wider than the screen |
| `e2e/spec-2045-machine-view.test.ts`, its part under Codev Cloud's path prefix, beside the ruling's test | A question asked from the Tower page is sent under the prefix, and its thread, which comes with the page's read of the items, shows there |

---

### Phase 3: Four kinds

**Dependencies**: Phase 2

#### Objective

An item can be a decision, a task, information or operational, and each reads and lints as the spec
says.

#### Files to Create / Modify

| File | Change |
|---|---|
| `servers/decisions/parse.ts`, `grammar.ts` | The kind line, taken out of the body |
| `servers/decisions/lint.ts` | The spec's table; a kind line anywhere else |
| `servers/decisions/splice.ts`, `routes.ts` | `unknown-kind` |
| `packages/types/src/api.ts` | `kind` |
| `packages/workspace-views/src/components/decisions/DecisionCard.tsx`, `packages/workspace-views/src/styles.css` | The kind in words; each kind's label; the line about passwords on a task |
| `apps/web/src/machine/DecisionsPanel.tsx`, `decisionsList.ts` | The kind on a row |

#### How it works

- **An unknown kind is not a new problem code.** The Tower page accepts only the problem codes it
  knows, so a page left open across an upgrade would refuse the whole list. The item carries
  `kind: 'unknown'` and what was written, and is not writable. A page from before this change shows
  such an item with no form and no reason.
- **No "Recommended" on a task or information**, on the card or the row: their words are not a
  choice.

#### Deliverables

- [ ] Everything in the table above
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] S5, S6, S7, S8
- [ ] Build and tests pass

#### Test Plan

| Test file | Covers |
|---|---|
| `decisions-parse.test.ts` | Each kind, none, unknown, misplaced, any letter case, Windows line endings. The existing fixtures parse as before but for `kind: 'decision'` |
| `decisions-lint.test.ts` | One good item of each kind; each fault in the table |
| `decisions-splice.test.ts`, `decisions-routes.test.ts` | A ruling on each kind, and on an unknown one |
| `packages/workspace-views/src/__tests__/DecisionsView.test.tsx`, `decisionsPieces.test.tsx` | Labels; the password line; an unknown kind takes no word and takes a question |
| `e2e/decisions-tab.test.ts` | One item of each kind, ruled in a browser |

---

### Phase 4: Groups and one count

**Dependencies**: Phase 3

#### Objective

Items are grouped by kind, and every place that gives a number gives the same one.

#### Files to Create / Modify

| File | Change |
|---|---|
| `packages/workspace-views/src/components/DecisionsView.tsx` | Groups; the count of waiting items |
| `apps/web/src/machine/decisionsList.ts`, `DecisionsPanel.tsx` | Groups; the workspace menu |
| `apps/web/src/machine/overview.ts`, `OverviewView.tsx`, `machineTree.ts` | The Overview block; "3 waiting on you" |
| `servers/machine-decisions.ts`, `servers/tower-routes.ts`, `packages/types/src/api.ts` | `attention` in the overview |
| `apps/web/src/hooks/useTabs.ts`, `components/App.tsx` | The workspace tab's number |
| `apps/vscode/src/views/cockpit.ts` | The Cockpit entry's number |
| `commands/machine-render.ts` | `afx machine decisions` and `afx machine` count waiting items |

#### How it works

- **`attention` is added per request**, beside the live agents, not inside the overview's shared
  build, and only for a running workspace. A file unchanged since the last read costs one file check.
- **Items ruled but not yet closed** stay in their group on the workspace's tab, as today, and are
  not counted.
- **The workspace menu gives way.** A row the Overview sends the owner to shows even if the menu
  hid it, and a chosen workspace with nothing left shows everything again.

#### Deliverables

- [ ] Everything in the table above
- [ ] Tests for this phase
- [ ] The time `/api/overview` takes, before and after

#### Acceptance Criteria

- [ ] S9, S10
- [ ] The middle time of 200 overview reads with a decisions file rises by no more than 2 ms: measured
  once and reported in the PR, not a test, since a loaded machine would fail it
- [ ] Build and tests pass

#### Test Plan

| Test file | Covers |
|---|---|
| `apps/web/__tests__/machine/` list and overview tests | Order, groups, menu, counts |
| `packages/workspace-views/src/__tests__/DecisionsView.test.tsx` | Groups on the workspace's tab |
| `machine-decisions.test.ts`, `tower-routes.test.ts` | `attention`: a file, none, unreadable, a stopped workspace; an unchanged file is not read again |
| `apps/web/__tests__/useTabs.decisions.test.ts`, `TabBar.test.tsx` | "Decisions 5", and no number at none; step 5 changes the word |
| `apps/vscode/src/__tests__/cockpit-provider.test.ts` | A number, "no file", and an older Tower |
| `machine-commands.test.ts` | Local and another Tower's counts |
| `e2e/spec-2045-machine-view.test.ts` | S9 and S10 in a browser |

---

### Phase 5: The rename

**Dependencies**: Phase 4

#### Objective

Everything a person reads says Attention, and every old name in the spec's table still works.

#### Files to Create / Modify

| File | Change |
|---|---|
| `packages/workspace-views/src/components/` (`DecisionsView.tsx`, `WorkView.tsx`, `decisions/DecisionCard.tsx`, `decisions/HeldDrafts.tsx`) | Headings and messages; "Closed" for "Ruled"; the Work tab's list becomes "Pull requests and builders" |
| `packages/codev/src/lib/pr-gate-audit.ts`, `packages/codev/src/commands/doctor.ts` | The two warnings that name that list |
| `apps/web/src/hooks/useTabs.ts`, `apps/web/src/machine/` (`DecisionsPanel.tsx`, `OverviewView.tsx`, `overview.ts`, `machineReads.ts`, `targets.ts`, `MachineView.tsx`) | Labels and messages |
| `packages/codev/templates/tower.html` | The tab's label |
| `apps/vscode/package.json`, `src/extension.ts`, `src/views/cockpit.ts`, `src/cockpit/arrange.ts`, `src/workspace-views/decisions-panel.ts`, `decisions-bridge.ts` | Titles and messages; ids stay |
| `cli.ts`, `commands/attention.ts`, `commands/decisions.ts`, `commands/machine.ts`, `commands/machine-render.ts` | `afx attention init` and `lint`, `afx machine attention`; the old commands stay as the same functions |
| `servers/decisions/` (`routes.ts`, `file.ts`, `lint.ts`, `parse-cache.ts`, `template.ts`) | Messages; a new file's heading |

#### How it works

"Decisions file" stays where it means the file itself, whose name does not change. "Decisions" as
the name of one kind, and of its group, stays.

#### Deliverables

- [ ] Everything in the table above
- [ ] Tests for this phase; the existing tests and browser suites that name the tab, updated
- [ ] A second set of screenshots, with everything in, sent to the architect

#### Acceptance Criteria

- [ ] S11
- [ ] Build and tests pass

#### Test Plan

| Test file | Covers |
|---|---|
| `packages/codev/src/__tests__/spec-2209-names.test.ts` (new) | Reads the sources of the pages, VS Code and the commands with the TypeScript parser, plus `tower.html` and the extension's `package.json`, and fails on any person-read text calling the tab Decisions. It reads text and labels, not comments. What remains is on a list, each with its reason |
| `attention-cli.test.ts`, `decisions-init.test.ts`, `packages/codev/src/__tests__/cli/decisions-lint.e2e.test.ts` | Old and new commands print the same |
| `apps/vscode/src/__tests__/contributes-cockpit.test.ts`, `cockpit-*.test.ts` | New titles, old ids |
| `apps/web/__tests__/App.decisions-deep-link.test.tsx`, `useTabs.*.test.ts` | Old links and the remembered tab |

---

### Phase 6: The instructions, in both trees

**Dependencies**: Phase 5

#### Objective

An architect reading its instructions knows the four kinds, how to raise and clear each, and how to
answer a question.

#### Files to Create / Modify

| File | Change |
|---|---|
| `codev/resources/decision-protocol.md`, and its twin in `codev-skeleton/` | The kinds, their life, one example of each; the message that opens each (`DECISION`, `TASK`, `INFORMATION`, `OPERATIONAL`); `CLEARED` and `WITHDRAWN`; questions; no secrets through the tab |
| `codev/resources/commands/agent-farm.md`, and its counterpart | The commands |
| `codev/roles/architect.md`, and its twin | Answering a question; raising each kind |
| `.claude/` and `.codex/` `skills/afx/SKILL.md`, here and in `codev-skeleton/` | The commands |
| `codev/resources/arch.md` | Where threads live; the file is no longer the only state |
| `apps/vscode/README.md`, `apps/vscode/scripts/cockpit-harness/README.md` | The new name |

#### Deliverables

- [ ] Everything in the table above
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] S17
- [ ] Build and tests pass

#### Test Plan

`decision-protocol-doc.test.ts`: the twins match; an example of each kind parses, passes the lint and
takes its words. `spec-2209-names.test.ts` reads these documents too.

---

## Every success criterion, and the test that decides it

| Criterion | Step | Decided by |
|---|---|---|
| S1. Ask, answer and rule at phone width, both pages | 2 | `e2e/decisions-tab.test.ts`, `e2e/spec-2045-machine-view.test.ts` |
| S2. The question reaches the architect, and its answer returns; also with the hub stopped | 1 | `attention.e2e.test.ts` |
| S3. A second question, answered out of order | 2 | `DecisionsView.ask.test.tsx`, and in a browser |
| S4. An answer during a half-typed ruling | 2 | The same |
| S5. Each kind takes its word | 3 | `e2e/decisions-tab.test.ts` |
| S6. Old files read the same | 3 | `decisions-parse.test.ts` |
| S7. An unknown kind | 3 | `decisionsPieces.test.tsx`, `decisions-routes.test.ts` |
| S8. The lint | 3 | `decisions-lint.test.ts` |
| S9. One count | 4 | `e2e/spec-2045-machine-view.test.ts` for the pages and the command; `cockpit-provider.test.ts` for VS Code, from the same overview field |
| S10. Order, and the workspace menu | 4 | `e2e/spec-2045-machine-view.test.ts` |
| S11. Names | 5 | `spec-2209-names.test.ts`, and the old-name tests |
| S12. Nothing writes a terminal | 1 | `decisions-ask.test.ts`: a question's one effect on an agent is its inbox row. `attention.e2e.test.ts`: while the architect's input box holds a half-typed line, the question stays held |
| S13. The file is untouched | 1 | `decisions-ask.test.ts` |
| S14. The edge table | 1, 2 | `attention-thread.test.ts`, `decisions-ask.test.ts`, `tower-routes.test.ts`, `DecisionsView.ask.test.tsx`, one named test a row |
| S15. Safe rendering | 2 | `DecisionsView.ask.test.tsx` |
| S16. A question cannot pass for a message | 1 | `decisions-ask.test.ts` |
| S17. The instructions | 6 | `decision-protocol-doc.test.ts` |

## Review and verify, after step 6

- **CI** runs the unit tests and both browser suites as it stands; no workflow changes.
- **Windows.** The change respells workspace paths in the database and adds commands, so I dispatch the
  Windows workflow on the branch and link it in the PR.
- **Size.** The Tower page's script, before and after, in the PR.
- **Verify.** I install nothing on the live Tower. On a scratch Tower at the PR's head I run the owner's
  whole path, with two stand-in architects and then with the hub stopped.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Agent profiles and this branch claim one database number | High | Low | The number is settled at the last merge of `main`; existing tests fail on a clash or a gap |
| `main` moves under the branch: it gained 36,000 lines today, some in files named here | High | Medium | Merge at step 1 and before the PR |
| A thread leaks to another Tower, or an answer breaks its paging | Low | High | That read keeps the plain parse; `peer-reads.test.ts` checks both |
| The overlay changes the shared parse, and a later read shows a thread twice | Low | Medium | It builds new items; a test reads twice |
| Many existing tests name the tab | High | Low | All in step 5, which changes nothing else, but for the message header's, in step 1 |
| The stand-in architect's screen does not satisfy the gate | Low | Medium | Its harness already passes the same gate in `send-integration.e2e.test.ts` |

## Documentation Updates

Step 6 lists them. Lessons go to `lessons-learned.md` at review.
