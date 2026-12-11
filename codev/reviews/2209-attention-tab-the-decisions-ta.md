# Review: The Attention tab

## Summary

The Decisions tab is now the **Attention** tab. Each item is one of four kinds (decision, task,
information, operational), and the owner can ask questions on any item and read the answers there
before giving a word. A question goes straight to the architect that owns the item, through the
inbox and its gate. The answer comes back with `afx attention answer`. Tower keeps questions and
answers in a new `global.db` table, so the hub's file keeps its format and its writers. Six plan
steps, one PR. Every place that gives a count now gives the same one: what is waiting on the owner.

## Spec Compliance

- [x] S1. Ask, see the question waiting, see the answer arrive without a reload, then give a word, at
  390 × 844 and at desktop width, on the Tower page and on a workspace's tab (step 2).
  `e2e/decisions-tab.test.ts` and `e2e/spec-2045-machine-view.test.ts` on scratch Towers. The second
  also runs under Codev Cloud's path prefix.
- [x] S2. The question reaches the owning architect through the real inbox gate, with its answer
  command, and the command puts the answer on the item. The same exchange works with the hub's
  terminal stopped (step 1, `attention.e2e.test.ts`, run locally: CI does not run that suite).
- [x] S3. Two questions answered out of order: each answer lands under its own question
  (step 2, `DecisionsView.ask.test.tsx` and the browser suite).
- [x] S4. An answer that arrives during a half-typed ruling leaves the ruling as it was, and it
  submits (step 2, same tests).
- [x] S5. Each kind shows its label and its words, takes its word, and the hub is told (step 3,
  browser). The kind is named once, by its group's heading, not by a chip on every card. The
  architect made that change after seeing the step-5 screenshots (see Deviations).
- [x] S6. Files written before this change parse as before, plus `kind: 'decision'` (step 3,
  `decisions-parse.test.ts`).
- [x] S7. An unknown kind is named on its card, takes no word and takes a question (step 3,
  `decisionsPieces.test.tsx`, `decisions-routes.test.ts`, browser).
- [x] S8. The lint passes one good item of each kind and reports each fault in D2's table (step 3,
  `decisions-lint.test.ts`).
- [x] S9. One count: both tabs, the Overview, the Cockpit and `afx machine attention` (step 4,
  `spec-2045-machine-view.test.ts`, `cockpit-provider.test.ts`, `machine-commands.test.ts`).
- [x] S10. Groups in the order Operational, Tasks, Decisions, Information. The workspace menu narrows
  the list, and a reload clears it (step 4, browser).
- [x] S11. Nothing a person reads calls the tab Decisions, and every old name in D6 still works
  (step 5, `spec-2209-names.test.ts`, the old-command tests and the built-CLI suite).
- [x] S12. The question's one effect on an agent is its inbox row. While the architect's input box
  holds a half-typed line, the question stays held (step 1, `decisions-ask.test.ts`,
  `attention.e2e.test.ts`).
- [x] S13. Asking and answering leave the hub's file byte for byte the same (step 1).
- [x] S14. Each row of D3's edge table has a named test in `attention-thread.test.ts`,
  `decisions-ask.test.ts`, `tower-routes.test.ts` or `DecisionsView.ask.test.tsx`. One row changed
  at the plan gate: removing a workspace also removes its questions and answers (main-230).
- [x] S15. A script or raw tag in a question or answer does not run (step 2).
- [x] S16. A question that holds a message header, a closing line and a command reaches the agent
  quoted inside one message (step 1).
- [x] S17. The protocol, the command reference, the architect's role and the `afx` skill describe
  the four kinds and the questions, identical in both trees. `arch.md` no longer says the file is
  the only state (step 6, `decision-protocol-doc.test.ts`, `spec-2209-names.test.ts`).

Not done: test scenario 14 asks for VS Code's own harness (`cockpit-verify.mjs`). Its checks were
updated for this branch. One heading was missed and was fixed in the PR's first round. The harness
was not run: its default mode downloads a VS Code server, which needs the owner's word, and it
does not yet ask a question. The panel's path (asking, answers, the Cockpit's number and "no file")
is covered by the extension's unit tests.

## Deviations from Plan

- **Approval (main-230).** Removing a workspace removes its threads. Otherwise a workspace remade
  at the same path, whose ids start again at `main-1`, would show the old one's questions. The plan
  also made three additions the gate approved: the `unknown-kind` refusal, `to` on each recorded
  question, and `GET …/api/decisions/thread` for `afx attention show`.
- **Steps 2 and 3 overlapped.** The kinds were committed (9d03eb8da) before step 2's browser run,
  since they touch different files. Step 3 then checked them against its plan.
- **Step 3.** `grammar.ts` was not touched: the kind line's pattern is in `parse.ts`, and the lint
  uses the same one. The ruling on each kind is tested in `decisions-parse.test.ts` and through the
  route in `decisions-routes.test.ts`, not in `decisions-splice.test.ts`. The Tower page row now uses
  the card's rule for when to show a recommendation. Before the fix, the row said "main recommends …"
  on an unknown kind whose card showed none.
- **Step 4.** An item of a kind the page does not know goes in a last group, "Unknown kind". The
  spec did not place it. The Cockpit shows "not read" when `attention` is null.
  `afx machine decisions` counted items ruled but not yet closed as open; it now counts what waits
  (fixed in place).
- **Step 5.** The Work tab's "Needs Attention" list became "Pull requests and builders" (choice 8).
  After the screenshots the architect made four changes, from the owner's words about extra labels
  and buttons:
  1. The kind is said once, by the group's heading. Spec S5's "shows its kind in words" is met by
     the heading, not a chip.
  2. One password line per task card, above both boxes. The spec said "under both boxes".
  3. On a task or information item with one word (`seen`), that word starts chosen. A decision's
     word is never chosen for the owner.
  4. Rows look alike at phone width.

  The Tower page's tab row wrapped at 390 px. This predates the branch: Issue #2060's "N asking"
  chip made the row too wide. At phone width the tabs are now a little tighter, and the 360 px
  test checks they sit on one line.
- **Step 6.** The `CLEARED`/`WITHDRAWN` line in `## Ruled` is written
  ``- **<id>** · <title> → CLEARED <time> UTC: …``; the spec gave only the part from the arrow. A
  decision needs no kind line; the protocol says so, and the other kinds must have one. Fixed in
  place: the VS Code cockpit harness had four checks this branch made stale (a log line, the empty
  state's command, and three counts).
- **Database step.** This branch's migration is v30, and main is at v29. PR #2232 (Spec 2225, a
  shell on the machine page) also needs a step. Whichever PR reaches main second renumbers to 31 at
  its last merge of main.

## Consultation Feedback

Reviewers this project ran: Codex and Claude (`.codev/config.json` names those two; Gemini is not
configured here). Per the SPIR review trial, there were no per-step code reviews. The PR's rounds
run after this document.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: The thread's wire format was incomplete. → **Addressed**: D3's contracts give the
  exact `qa` entries, the fields older pages keep, and the order.
- **Concern**: No state for an unanswered question once the inbox has cleared its record of the
  message. → **Addressed**: "Waiting for web's answer · asked 40 days ago".
- **Concern**: "Builders cannot answer" was not enforceable. → **Addressed**: Constraints say the
  name on an answer is not verified, the same trust `afx send` has.
- **Concern**: The idempotency contract was missing. → **Addressed**: `requestId` scope and replay
  rules; a repeated answer is recorded once.
- **Concern**: Records grow without limit. → **Addressed**: accepted explicitly in Constraints and
  Risks.
- **Concern**: Cut the export warning. → **Addressed**: cut.

#### Claude (REQUEST_CHANGES)
- **Concern**: An old hub would misread `RULED <id>: (own words)`. → **Addressed**: the notice stays
  `QUESTION <id>:`.
- **Concern**: The claim that fields keep their meanings is false for `version`. → **Addressed**:
  the spec says it changes, and why `DECISIONS_API` stays 1.
- **Concern**: `byKind` has no reader. → **Addressed**: cut.
- **Concern**: Do the fixed words need descriptions? → **Addressed**: yes, with an example of each.
- **Concern**: A question could forge the message's frame. → **Addressed**: each line is quoted
  after `> `, with new criterion S16.
- **Concern**: D5 and D7 conflict over another Tower's count. → **Addressed**.
- **Concern**: `Impact` does not fit every kind. → **Rebutted**: kept, with what `Impact` means
  for each kind.
- **Concern**: `arch.md` says the file is the only state. → **Addressed**: added to S17.
- **Concern**: Which answer is current? → **Addressed**: the later one is last.
- **Concern**: Do faulty items count? → **Addressed**: yes, until the hub fixes them.
- **Concern**: Cut the kind filter. → **Addressed**: cut. The groups do its job, and D5 names a
  row of kind buttons as an option at the gate.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Removing threads with a workspace contradicts the approved spec. → **Addressed**:
  taken out of the steps and put to the gate, where the owner approved it (main-230).
- **Concern**: "Closed row" should be the collapsed open row. → **Addressed**.

#### Claude (COMMENT)
- Ten points: the header changes in step 1; "Decisions 5" in step 4; `WITHDRAWN` and the opening
  messages in step 6; `superseded` and messages cleared after 30 days; `hold-verdict.ts` named; step
  1 in two commits; the 2 ms budget as a measurement; `fingerprint` kept; times in the viewer's
  clock; an older page meeting an unknown kind. → **Addressed**, every one.
- **Concern**: Cut `afx attention show` and its route. → **Rebutted**: the approved spec names the
  command.

### PR (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Run the VS Code cockpit harness (spec scenario 14) and record its result. →
  **N/A here**: its default mode downloads a VS Code server, and downloads onto the machine need
  the owner's word. Its checks do not yet ask a question. The choice goes to the architect at the
  `pr` gate.

#### Claude (REQUEST_CHANGES)
- **Concern**: `cockpit-verify.mjs` still expects the Work heading "Needs Attention", and its
  README names it. → **Addressed**: "Pull requests and builders".
- **Concern**: Mailbox rows from asking and from ruling spell the workspace path differently. →
  **Rebutted**: both get the path `handleWorkspaceRoutes` has already normalized.
- **Concern**: The size check is built with question number 1. → **Addressed**: it is measured at
  the widest number.
- **Concern**: Inbox words such as `busy:user-text` can reach the owner's card. → **N/A**: that is
  the spec's choice; plain words for every surface is a follow-up.
- **Concern**: `withThreads` hashes every thread on each read. → **N/A**: it is bounded, and a
  follow-up if it shows in the timing.
- **Concern**: "0 waiting" sits beside the empty line. → **Rebutted**: the empty line shows only
  with no items, and the heading carries the count in every state.
- **Concern**: A `**Kind:**` line with no kind is shown as an empty kind. → **Addressed**: the
  card and the lint say the line names no kind.

### After round 1: the browser workflow

`dashboard-e2e.yml`, dispatched on the branch, failed one test. On Linux Chromium, whose default
font is wider, the empty Ask box's hint wrapped and was cut off in a one-row box. The empty box is
now measured like a full one: one row wherever the hint fits (the Mac, phones' system fonts), two
rather than a cut-off hint elsewhere. It is measured again when the window's width changes. The test
now checks the one-row height only where the hint fits, and a new test widens the letters to force
the wrap on any machine. Putting the old sizing back failed the new test at the assertion CI failed
on.

### The architect's integration review

The architect's own Codex review asked for three changes, all made in this PR:

1. **The item's id is quoted in the answer command.** The id comes from the hub's file, which
   nothing constrains, and it went unquoted into the command the architect is told to run.
   `questionMessage` and the CLI's own suggestion (`afx attention show <id>`) now write it with
   `shellWord`, as porch writes its printed commands. An ordinary id prints as before. Five hostile
   ids (`$(…)`, a backtick, `;` and `|`, a single quote, spaces and a glob) are tested by a round
   trip: the printed words go through `/bin/sh` with `printf` in place of `afx`. They come back as
   one word, and nothing runs. Unquoted, all five tests fail. Nothing else from the file lands in a
   suggested command.
2. **Respelling a workspace path on Windows settles a duplicate question.** Before, a question whose
   press of Ask was already recorded under the canonical spelling was skipped and then deleted, but
   its answers moved, renumbered, under no question or the wrong one. `moveAttentionThread` now
   moves question by question. A duplicate's answers go under the canonical copy's number, and an
   answer already there is the same answer. A duplicate whose request id the canonical spelling has
   on another item is dropped with its answers, and reported. The other questions are numbered after
   those already there. Four new tests fail on the old code.
3. **The card says who it could not ask.** "No architect is registered in this workspace" was also
   shown when architects exist but neither the one the id names nor `main` does. The card and Tower's
   refusal now say "Neither web, whose item this is, nor main is an architect in this workspace", or
   "main is not an architect in this workspace" when the id names `main` or nobody. The id rule now
   lives once in `workspace-views` (`architectOfDecisionId`), and the Tower page's list uses it. The
   views name the hub `main` in text, as their other notes do, since they import nothing of the sdk
   but its builder helpers (`import-boundary.test.ts`).

## Lessons Learned

### What Went Well

- **Keeping threads out of the hub's file.** Because Tower keeps the threads in its own database,
  the file's parser, its writers and the ruling's write path did not change. A question and its
  inbox message are saved in one transaction, and S13 (file untouched) holds by construction.
- **A real-Tower e2e for the headline path in step 1.** It ran the whole exchange through the inbox
  gate with stand-in architects before any page existed, including the hub-stopped case and a
  half-typed line holding the question.
- **Screenshots at phone width after steps 2 and 5** led to six changes no test or reviewer had
  asked for. Each was cheap because it came before the next step built on it.
- **Guarding the rename with the TypeScript parser** (`spec-2209-names.test.ts`). It tells person-read
  text from program names and comments. A mutation that put the old name back on two labels failed
  it at the right lines.

### Challenges Encountered

- **The page skips a document whose version is unchanged.** Threads outside the file would never
  have reached an open page. The overlay's version hashes the file's version with the threads.
  Another Tower's paged read compares the file's own version, so it gets the plain parse.
- **A strict reader on the Tower page.** It refuses a whole list holding a problem code it does
  not know, so an unknown kind travels as `kind: 'unknown'`, not as a new code.
- **Chrome's textarea measurement.** An empty auto-growing box measured two rows because the
  placeholder wrapped. Found in the first browser run. The fix (keep an empty box one row) then
  cut the hint off on Linux's wider font, which only the dispatched browser workflow showed.
- **Load.** Several unrelated tests timed out under load during porch's full runs and passed alone
  (Flaky Tests below). Each full run took 8–9 minutes at a load of 15–50.

### What Would Be Done Differently

- Run each step's browser suites before porch's check, not after. Step 2's browser tests were
  written and committed before their first run. They passed, but step 3's code had to land
  meanwhile.
- Run `overview-agent-state.test.ts` whenever the overview route's imports change. Its whole-module
  mocks lacked the two new helpers, and only porch's full run caught it.

### Methodology Improvements

- Porch's `build` and `tests` checks run `packages/codev` only. This branch changed `apps/web`,
  `apps/vscode` and `packages/workspace-views` heavily, and their suites ran only because each step
  ran them by hand. A check per changed package would catch that without relying on memory (the
  same gap is noted from Spec 2045 in lessons-learned).

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` (step 6, commit 3d7e95567):
  - the `attention_thread` table (migration v30) under global.db's tables;
  - the "Attention View" section: kinds, questions (routes, `withThreads`, delivery state, and the
    peer read staying plain), the one count, and the file no longer being the only state;
  - the Tower page and VS Code arrange notes renamed.
- Hot tier: no change. The thread store is subsystem detail. The cross-cutting rules it follows
  (inbox-first messaging, single global.db, server/client isolation) are already in
  `arch-critical.md`.

## Lessons Learned Updates

- Routed: cold — Architecture — state kept beside a file, on a page that caches by the file's hash,
  must feed that hash; one meaning of the version per reader.
- Routed: cold — Architecture — carry a new state to a strict page as a field value, not a new
  problem code.
- Routed: cold — Process — send phone-width screenshots mid-build; six changes came from two sets.
- Routed: cold — Testing — check a rename with the TypeScript parser, not grep, and alias the old
  commands.
- Routed: cold — UI/UX — Chrome counts a wrapped placeholder in an empty textarea's `scrollHeight`;
  size the empty box to it, and check on Linux fonts.
- Routed: cold — Security — text from a file that lands in a command an agent is told to run is
  quoted, and tested by a round trip through a shell.
- Hot tier: no change. None of these is cross-cutting enough to displace a current hot lesson.

## Flaky Tests

None of these files is changed by this branch. Each was left running, and each passed when rerun.

- `packages/codev/src/agent-farm/__tests__/e2e/spec-2041-machine-tab.test.ts`, "Machine shows
  load, memory, …": compares the page's memory line with a second live read, and the macOS
  memory-status percentage moved between the two (66% read, 65% and 67% shown). The file passed on
  rerun (8 of 8).
- Timeouts under machine load (load 15 to 50) in porch's full runs:
  - `packages/codev/src/__tests__/bugfix-1455-pr-create-concept.test.ts` (gitea's 200-shaped
    answer);
  - `packages/codev/src/__tests__/forge-jira-preset.test.ts` (auth-status);
  - `packages/codev/src/__tests__/claude-cli.test.ts`, "readClaudeAuthStatus (scenario 16)";
  - `packages/codev/src/__tests__/consult.test.ts` (the stub claude's `--version`);
  - `packages/codev/src/__tests__/spec-1229-pr-state.test.ts`;
  - `packages/codev/src/agent-farm/__tests__/bugfix-2137-git-argv-limit.test.ts`.

## Follow-up Items

- **The database step.** If PR #2232 (Spec 2225, a shell on the machine page) reaches main first,
  this branch takes v31 at its last merge of main.
- **Issues read for overlap.** #1970 (the count in the overview and the Cockpit) is delivered here
  and can be closed with this PR. #1839 (times in the viewer's clock) is half delivered, for
  question and answer times; times in the `## Ruled` list stay with it. #1843 (options separated by
  ` · `) and #1838 (report a bad `_Zone:` line once) are separate faults, left open. #1891
  (impact-first items) is already built; only its idea for porch's verify gate remains, so close it
  with that idea split out.
- **Not in this change** (the spec's own list):
  - telling the owner of an answer when no page is open;
  - Tower raising or closing operational items itself;
  - kinds or threads in another Tower's read;
  - renaming the file.
- **VS Code cockpit harness.** `cockpit-verify.mjs` was updated but not run (the download needs
  the owner's word). Running it means adding an ask check to `verify decisions`.
- **Plain words for held messages.** A held question can read "Not yet with web: busy:user-text"
  on the owner's card. That is the inbox's own wording, which `hold-verdict.ts` gives every surface.
  Plain words belong there, for all of them.
- **The page's version over threads.** `withThreads` hashes every recorded thread on each read.
  That is bounded, but it grows with the records. A per-item summary (the highest row id) would
  bound it, if it ever shows in the overview timing.
