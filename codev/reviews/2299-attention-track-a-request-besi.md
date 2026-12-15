# Review: Attention — track a request, a collapsed Tracking list, and a line to the Machine Manager

## Summary

A request to a workspace's `main` now has a second button, Track, beside Done. Track sets the request
aside: it leaves the open list and every count, and sits in a collapsed Tracking group at the end
of the Attention page, with its thread, its reply box and Done. The next answer brings it back to the open
list, marked "Tracked". Each press also sends the machine's Machine Manager one `TRACK` line through the
inbox, so it can follow the work and tell the owner; Done on a tracked request sends it one `DONE` line.

A press is an insert-only row in a new table (migration v33) holding how many of the request's answers the
owner had been given. Whether a request is set aside is worked out from that on each read and stored
nowhere. The work is six plan phases, one commit each: storage, Tower, command line with the role and the
docs, the shared view, the Tower page, and browser acceptance.

## Spec Compliance

- [x] On the Tower page, Track on an answered request moves it to the collapsed group, the count drops by
      one with no reload, and the Machine Manager's inbox holds one `TRACK` line with the workspace, the id
      and the title (Phases 1, 2, 5; `spec-2299-track.test.ts`).
- [x] The same from a workspace's own Attention tab (Phase 4; same suite).
- [x] The opened group shows each request's title, folded thread, reply box and Done (Phases 4, 5; same
      suite; `DecisionsView.requests.test.tsx`, `DecisionsPanel.test.tsx`).
- [x] A new answer brings it back, counted and marked "Tracked", with Track and Done, no reload (Phases 1,
      4, 5; same suite).
- [x] Track again sets it aside again and sends another line (Phases 1, 2; same suite).
- [x] Done on a tracked request, from either list, sends the Machine Manager one `DONE` line; on one never
      tracked, none (Phase 2; `decisions-requests.test.ts`; the group's Done also in the browser).
- [x] It counts nowhere, neither as waiting nor as #2295's responding: the workspace view, the Tower page's
      panel, menu, tree chips and Overview, `attention`, `openDecisions`, `openRequests` (Phases 1, 2, 5, and the merge of #2306; `attention-thread.test.ts`, `tower-routes.test.ts`,
      `decisionsList.test.ts`, `overview.test.ts`).
- [x] A reply on a tracked request reaches `main` and leaves it tracked (Phases 1, 4; browser suite).
- [x] An answer the page did not have when Track was pressed keeps the request open (Phase 1;
      `attention-thread.test.ts`).
- [x] Track sets aside a request whose thread is folded and holds superseded answers (Phases 1, 4; a
      thread of four answers, one superseded, sends 4).
- [x] A repeated press records and sends nothing (Phases 1, 2).
- [x] A Machine Manager at an empty prompt gets the line at once; with none running it is held, then
      delivered when one starts, and no architect is told about it (Phase 2;
      `spec-2041-mailbox-machine-scope.test.ts`; `spec-2299-manager-line.test.ts`).
- [x] The line is framed as the owner's, through the inbox and the gate (Phase 2; `tower-routes.test.ts`).
- [x] The line's command prints the thread, run as printed from the Machine Manager's own directory (Phase
      3; `attention-cli.test.ts`; `spec-2299-manager-line.test.ts` runs the built `afx` in its terminal).
- [x] `afx attention track`, `requests` and `tracked` do what the spec says (Phase 3;
      `attention-cli.test.ts`).
- [x] The role has the section, with its reason, and the role Tower writes for a launch has it; the test
      holds its meaning and reads the file with line endings normalised (Phase 3;
      `spec-2299-machine-manager-role.test.ts`).
- [x] An existing host compiles and renders unchanged; a document without `tracked` shows neither Track
      nor the group (Phase 4; `decisions-api.test.ts`, `DecisionsView.requests.test.tsx`; the packed check
      in CI's `test.yml`).
- [x] `afx workspace remove` deletes the rows (Phase 1).
- [x] Unit tests for every layer, and a browser suite at phone width first, on a scratch Tower (Phase 6).
- [x] 16 screenshots, phone first, in `codev/reviews/2299-attention-track-a-request-besi/`.
- [x] `dashboard-e2e.yml` dispatched on the branch before the `pr` gate, and named in the PR: run 49418634640 on
      `c729a9db0` passed, as did the Windows run 49418638732.

## Deviations from Plan

- **Phase 2 (Tower).** The plan skipped the page's own lines at the point where a sender is told its mail is
  held. They are now left out of the three mailbox queries those notices are judged by. With the skip alone,
  an old `TRACK` line still set the age of the waiting mail, so an agent writing to a Machine Manager that is
  off would have been told at once that its own new message was stuck.
- **Phase 3 (command line).** The plan had `afx attention tracked` say when one workspace's requests could
  not be read. That read answers for every workspace or fails as a whole, so a workspace without them can
  only mean a Tower older than Track, and that is what it says.
- **Phase 6 (browser).** The helpers of the requests suite moved to `requests-suite.ts`, as the plan allowed,
  since both suites need them. This work changed none of the requests suite's tests; #2306 added its own.
- **After the phases: #2306 (#2295, the Responding count) merged first.** Main was merged by hand, and three
  things were built that no phase had:
  - A tracked request is in neither of Tower's two counts. The plan knew only the waiting one.
  - The Tower page's workspace menu shows 0 for a workspace with nothing but tracked requests, where #2306's
    words for "nothing to count" would have left empty brackets.
  - On the Tower page, a card the owner is typing a reply in comes back open when an answer brings its request
    back, with the words and the cursor, as #2306 does for a card moving between its two groups.
- **Main merged twice more before the gate** (#2297, the busy-machine test repair, then #2318): no conflict. #2297's new guard, that no unit
  test writes a new executable, passes on the merged tree.
- **The Windows run found three faults in this branch's own tests**, none in its code. The test of the counts on the Overview stored a request
  under the temp path as given, which on Windows can be an 8.3 short name, while Tower keys rows by the full spelling. Two `--workspace`
  tests named a workspace `/w/Two`, which on Windows a typed path resolves onto the current drive. Each now uses what Tower would hold
  on that system.
- **A tracked request whose reply was dismissed stays in Tracking.** #2306 made a request whose message was
  dismissed from the inbox wait on the owner. A tracked one is set aside until an answer comes, so it stays
  where it is and its thread says that `main` did not get it.
- **Order of work.** With the architect's agreement the phases were built and committed in order ahead of
  porch, and porch's steps were then run in order, none skipped.

## Cost

One more grouped query each time a workspace's open requests are read. Measured once on a scratch database
with 100 open requests of five exchanges each, 50 of them tracked: 0.03 ms of a 2.2 ms read (medians of 500).

## Consultation Feedback

This repository names two lanes, codex and claude, so no Gemini review ran. Per-phase reviews are off for
ASPIR.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: "at a prompt" was listed among the states that hold the line → **Addressed**: an empty prompt
  gets it at once; the states that hold it are named, with a criterion and a test for each side.
- **Concern**: "oldest first" undefined → **Addressed**: by when the request was started, everywhere.
- **Concern**: authorization of `--workspace` → **Addressed**: every call uses the client's key; a test holds
  the new route to it.
- **Concern**: `afx attention track` could be cut → **Rebutted**: the issue asks for it.

#### Claude (REQUEST_CHANGES)
- **Concern**: the owner's frame does not fall out of today's routing, which would call the page a builder →
  **Addressed**: named in the contracts, built and tested.
- **Concern**: "answers shown" is ambiguous on a folded thread → **Addressed**: it is the number of answer
  entries in the document held. Built as the rendered count, Track would have done nothing on any long thread.
- **Concern**: the mitigation for a mistaken press was untrue → **Addressed**: reworded, and "no way to stop
  tracking but Done" is named as a limit.
- **Concern**: the SDK was missing from the contracts → **Addressed**.
- **Concern**: cut `afx attention track` → **Rebutted**: the issue asks for it.
- **Concern**: sort key, shell quoting, "Ask the person first" → **Addressed**.

### Plan Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: only one copy of the architect's role was named → **Addressed**: both.
- **Concern**: `answers` validation → **Addressed**: negative, fractional, not a number, and text are refused.
- **Concern**: a checklist for the PR's text → **Addressed**: the plan's "What the PR says".
- **Concern**: the measurement is optional → **Rebutted**: kept, once, as a throwaway script.

#### Claude (COMMENT)
- **Concern**: tracked rows flagged inside the Tower page's `requests` would repeat the approach the spec
  rejected → **Addressed**: a list of their own, so no count had to change.
- **Concern**: the two functions that must change were not named → **Addressed**.
- **Concern**: what Done answers when the Machine Manager's line cannot be saved → **Addressed**: an error,
  with nothing recorded.
- **Concern**: the packed type check is CI's, and would not use the new types → **Addressed**: its consumer
  gained a second host that tracks.
- **Concern**: the log line that takes a workspace's name → **Addressed**.
- **Concern**: the simpler route of saving the line with no workspace → **Addressed**: the reason it was not
  taken is in the plan.

### PR Phase (Round 1)

#### Codex (REQUEST_CHANGES)
Nothing in the code. Both points are about the workflows run on request.
- **Concern**: the dashboard and Windows runs had not finished → **Addressed**: the `pr` gate is asked for only
  once both have passed, and the PR names the runs.
- **Concern**: the checklist line for `dashboard-e2e.yml` was not ticked → **Addressed**: it is ticked once the
  run has passed, not when it is started.

#### Claude (APPROVE)
- **Concern**: `afx attention tracked` sorts by a time that is only to the minute → **Addressed**: the spec says
  oldest first, and a request back on the open list was printed before one started earlier in the same minute.
  It sorts by the exact instant Tower sends with each entry, and a test holds it.
- **Concern**: a workspace whose `requests` were null would be reported as an older Tower → **Rebutted**: the type
  has no null. `requests` is absent only from another Tower's read or an older Tower's, and the command reads
  this machine's Tower, which fills it for every workspace.
- **Concern**: a Track line is not checked against the 48 KB message limit → **Rebutted**: its title is cut at 120
  characters, its id has a fixed form, and the rest is a workspace's name or path, which the system limits to a
  few KB.
- **Concern**: the workflow runs → as for Codex.

## Lessons Learned

### What Went Well

- The spec review caught the one fault that would have made the feature useless in practice: counting the
  answers drawn, not the answers held. A one-question test would have passed.
- Keeping `open` to mean "still needs the owner" and adding `tracked` beside it meant no existing count,
  page or embedding host had to change.
- The delivery test runs the line's command as it is printed, in the Machine Manager's own terminal. That is
  the step the Machine Manager actually takes.

### Challenges Encountered

- **Held mail has an age.** Leaving one kind of line out of a notice was not enough while that line still set
  how long "the mail" had waited. The rule had to live in the queries.
- **Busy machine.** Porch's first run of the storage phase ended on time limits, as below. A first start of a
  newly written program took 0.65 s there, against 0.006 s the second time, and the suites that failed write stub programs.
- **A merge that was wrong without a conflict.** The Tower page's menu took tracked rows as `add(row, false)`: listed,
  not counted. #2306 gave `false` a second meaning, "responding", in lines git merged by itself, so every tracked
  request would have counted as responding. It was found by reading the merged files whole, not the conflicts alone.

### What Would Be Done Differently

- Look at the pictures before running a browser suite a second time for another reason: the opened group was
  first photographed above its own buttons.

### Methodology Improvements

- None.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`: State Management: the `attention_thread` paragraph now
  covers `attention_request_tracked` (migration v33, insert-only, one row per press that covers more answers
  than the last), how "set aside" is worked out from it and never stored, and that removal and path
  canonicalization cover all three tables.
- Routed: cold — `codev/resources/arch.md`, Attention View: a new "Tracking a request (Spec 2299)" bullet: the
  route and its `answers`, `tracked` beside `open` and what its absence means, the `TRACK` and `DONE` lines with
  their frame and scope, why no held-mail notice is raised for them, and that the Machine Manager asks an
  architect to answer rather than answering.
- No hot-tier change: the line goes through the existing inbox-first rule, already in `arch-critical.md`.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2299] A mark that something new should lift records what it covers, not
  that it is set.
  - Applies when: a person puts a thing aside until it changes. Does not apply when: only the person can lift
    the mark (Done).
  - Came from: something that went right (the answer path needed no change, and a raced answer is not hidden).
- Routed: cold — Architecture — [From 2299] A page that sends how much the person has seen counts what it
  holds, not what it draws.
  - Applies when: part of the list is folded, struck through or paged on screen. Does not apply when: the
    server already knows which entries were opened.
  - Came from: something that nearly went wrong (caught by Claude's spec review).
- Routed: cold — Architecture — [From 2299] To leave one kind of row out of a notice, leave it out of every
  query the notice is judged by, not only at the point where the notice is sent.
  - Applies when: a notice depends on a count or an age over several rows. Does not apply when: each row is
    judged alone.
  - Came from: something that went wrong (found while building the Tower phase, before its commit).
- Routed: cold — Testing — [From 2299] A test that ran out of its time limit goes on running under the tests
  after it, so failures just after a timeout in the same file are not evidence of their own.
  - Applies when: reading a run with many failures, or a busy machine's. Does not apply when: each test runs
    in a process of its own.
  - Came from: something that went wrong (two failures of a few milliseconds in `record-reader.test.ts`).
- Routed: cold — Process — [From 2299] After merging a branch that changed the same code, read the merged files
  whole: git settles lines, not meanings.
  - Applies when: both sides changed the same function or the meaning of one of its arguments. Does not apply
    when: the two sides share no file.
  - Came from: something that went wrong (a tracked request counted as responding, in lines with no conflict).
- No hot-tier change. Both hot files are at their cap, and none of these changes a cross-cutting rule.

## Flaky Tests

All of these are from before this change, in files it does not touch, and all are left running.

- CI's `CLI Tests (macos-latest)` job, on the merge of main before verify: no test failed. The job's build ran out of memory
  in `scripts/build-workspace-views.mjs`, before any test, as it had on another branch the day before (#2332).

- `packages/codev/src/agent-farm/servers/conversation/__tests__/record-reader.test.ts`, "reads the same entries
  both ways, wherever lines and chunks end": needs about 5 s of its 5 s limit. Once it times out, it disturbs later
  tests in the file. With a longer limit the file passed three times of three.
- `packages/codev/src/commands/consult/__tests__/`: `bugfix-2021-codex-isolation.test.ts`,
  `bugfix-2049-agy-failure-reasons.test.ts` and `bugfix-1880-codex-binary.test.ts` ran out of the 5 s limit on a busy
  machine. Each writes a stub program and starts it at once. One saturated run had 63 failures, all time
  limits or tests disturbed by one.
- `packages/codev/src/agent-farm/__tests__/bugfix-2193-clean-stop.test.ts`, "waits, when it stops, for the close of a
  connection a reconnect let go a moment before": failed porch's check once and one run in three alone. Its clock started
  at the stop, and the wait it measures starts at the reconnect. Fixed here, in the test only; six runs of six pass.
- `packages/codev/src/agent-farm/__tests__/bugfix-1871-cloud-identity.test.ts`, "invalid_api_key after a successful connect
  marks the config deregistered and stops retrying" (#2313): failed porch's check once, waiting for the system to report a
  file change. Fixed by a commit cherry-picked from #2294's branch. That fix is on main now, so the file is no longer in this
  change.
- The answer to the first two is already on main: `CODEV_TEST_LOADED_MACHINE=1` gives macOS and Linux the limits Windows
  has, for one run. It was set for porch's checks from the second phase on.
- Environment, not a flake: `apps/web/__tests__/machine/MachineView.test.tsx`, "mounts the view once…", fails on
  Node 26, where `localStorage` is undefined, without this change too. CI runs Node 22. PR #2311 fixes it.
- Windows, on main before this change: eight tests failed (#2298), fixed on main since by PR #2307.

## Follow-up Items

- How the owner is told is the weak spot. The Machine Manager asks the workspace's architect to put the news in
  the thread, and the architect may not. #2296 gives it a way to notify the owner itself.
- A Machine Manager that is already running has the role text it was started with. It gets the new section with
  a new conversation, which is the owner's to ask for.
- VS Code's Attention panel still shows requests read-only, so it has no Track.
- Track is on requests only, by the owner's word. Decisions, tasks and the other items have none.
