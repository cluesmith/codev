# aspir-2299: Track a request, the Tracking list, a line to the Machine Manager

## Specify (2026-12-14)

- Read the requests feature as merged (Spec 2269), the shared views, the landing page's panel, the
  inbox's machine scope, and issues #2294, #2295, #2296.
- **Rule for "comes back":** a press of Track records how many of the request's answers the page was
  showing. The request is set aside while it has no more answers than that. Derived from insert-only
  rows, so the answer path is untouched; a repeated press is harmless by the primary key; and an
  answer that arrived just before the press is not hidden in the collapsed list.
- **Separate list on the wire** (`requests.tracked`, optional) rather than a flag inside `open`: every
  count already reads `open`, and #2295's Responding count will too, so none of them has to learn of
  tracking.
- **Found while reading:** mail held for the Machine Manager makes Tower tell its *senders*, falling
  back to the sender's workspace architect. An owner's press has no agent behind it, so `main` would be
  told of "a message you sent" that it did not. The Attention page's lines are left out of that notice.
- **Found while reading:** a message from the Attention page to machine scope would take the builder
  frame. It needs the `[USER via Attention tab]` frame, as to an architect.
- `afx send manager` refuses mail to a Machine Manager that is turned off. The issue says the press
  works and the message waits, so these lines are saved whatever its state.

### Scope widened by the owner's two answers (same day, through `main`)

- "Only requests for now": no Track on decisions. "Tracked also means that the machine manager should
  track it": the manager follows a tracked request until Done. Added: a section in its role text,
  `afx attention tracked` (machine-wide, with threads), `afx attention show --workspace`, and the
  command in the `TRACK` line.
- **Raised before building:** the manager cannot answer in a thread today, and letting it would strike
  through the architect's own answer (#2248) or count as the answer the architect still owes. `main`
  decided: the manager asks that workspace's architect to put the news in the thread as a whole answer;
  no new permission. The weak spot (the architect may not act) is said in the spec; #2296's notify
  replaces the path.
- **Facts accepted:** a new conversation gets the role but no first turn; a running manager gets the new
  section only with `afx manager restart --new-conversation` (the owner's word, asked at the gate);
  nothing wakes the manager when a builder or PR moves; the role has no copy under `codev/roles`.
- The first spec reviews were stopped part way and run again on the revised spec.

## Plan (2026-12-14)

- Spec reviewed by two models, both asking for changes; all taken but one (cutting `afx attention
  track`, which the issue prescribes). The one that would have been a real fault: "answers shown" read as
  the rendered count would have made Track a no-op on any folded thread. It is the number of answer
  entries in the document held.
- Six phases: storage, Tower, command line and role and docs, shared view, landing page, browser.
- Plan reviewed by two models, both approving with comments. Taken: the landing page keeps tracked rows
  in a list of their own rather than flagged among `requests` (the spec's rejected approach, one layer
  up); what Done answers when the manager's line cannot be saved; every malformed `answers`; both copies
  of the architect role; the packed type check is CI's, not the build's. Porch moved on to Implement.
- From `main`, for awareness: #2296 also tells the manager "tracked" and "no longer tracked", and adds role
  text about tracked requests to the same file. This project's `TRACK` line stays. Whichever merges second
  fits its words to the first, so the role section ends with how to tell the owner, where a "how to
  notify" paragraph can follow.

## Implement (2026-12-14)

- **Storage.** Migration v33 is free on main as of this phase, so `attention_request_tracked` takes it.
  "Set aside" is computed in `readRequests`, the one read of open requests, and the waiting count reads
  it there. A request id is also not drawn again while a Track row has it, so new words can never start
  out set aside. `afx workspace remove` prints the rows it deletes as "Track records": they are presses,
  not requests, and one request may have several.
- The worktree had no dependencies installed. An offline install from the local store worked; nothing was
  downloaded.
- **Built ahead of porch, by the architect's word.** The phases are committed here in order, and porch's
  steps are then run in order, none skipped. Until porch has run a phase's checks, what ran by hand is
  named with the phase.
- **Tower.** One change from the plan. It skipped the page's lines where the Machine Manager's senders are
  told of held mail; they are now left out of the three mailbox queries those notices are judged by. With
  the skip alone, an old `TRACK` line still set the age, so an agent that wrote to a Machine Manager that is
  off would have been told at once that its own new message was stuck. By hand: types clean, the 15 test
  files that touch this pass (901 tests).
- `record-reader.test.ts` ("reads the same entries both ways, wherever lines and chunks end") timed out once
  in a full run on a busy machine and passed alone. Not touched here; to be named in the PR as flaky.
- **Command line, role, docs.** `afx attention track`, `tracked`, and `show --workspace`; the role's section
  ends with how to tell the owner, so another paragraph can follow it. The plan had `tracked` say when one
  workspace's requests could not be read; that read answers for all workspaces or fails as a whole, so a
  workspace without them can only mean an older Tower, and that is what it says. A `TRACK` line's command is
  tested as a shell reads it, from a directory in no workspace. By hand: types clean, the SDK's client tests
  (190) and the 21 files that touch commands, roles, docs and skills (476) pass.
- **Porch's first run of the storage phase ran out of its 30 minutes** on a busy machine. Its 63 failures were all
  time limits, or tests knocked over by one that had timed out before them; none in a file changed here. Two
  in `record-reader.test.ts` failed in milliseconds, so they were looked at on their own: the "both ways" test needs about
  5 s of its 5 s limit, and once it times out it goes on running under the tests after it. With a longer limit
  the file passes three times of three. The step is run again.
- **The shared Attention view.** Built as planned. Done and Track share one "press" in the draft store, with one place
  for the reason a press did not go. By hand: types clean in both packages, the six test files it touches
  (218 tests). The packed check's second host waits for CI, since running it here would download packages.
- **The Tower page.** Tracked rows are a list of their own, so no count on the page had to change. Their rows are
  open inside the collapsed group, so one click shows each request; each can be folded. By hand: types clean;
  296 of 297 tests in the five files pass. The other, in `MachineView.test.tsx` ("mounts the view once…"), fails the same
  way without this change: Node 26 leaves `localStorage` undefined in it, and CI runs Node 22.
- **Browser acceptance.** Run on scratch Towers of its own, at phone width first. `spec-2299-track.test.ts` walks the owner's path
  from the Tower page and from a workspace's tab; `spec-2299-manager-line.test.ts` presses Track with the stub
  Machine Manager stopped, starts it, sees the line delivered, and runs the command the line ends with in its terminal.
  All passed the first time, with the requests suite (8), whose helpers moved to `requests-suite.ts` because both need them. The
  track suite was run once more so that the pictures of the opened group show its reply box and Done on a phone.
- The read of requests that Track adds costs about 0.03 ms of a 2.2 ms read, with 100 open requests, 50 of them tracked.
- **Porch's storage step passed on its fourth run.** The three before it failed on the 5-second test limit only, each on
  different tests that write a stub program and start it at once, none in a file changed here: 63 failures, then two
  (`bugfix-2021-codex-isolation.test.ts`, `bugfix-2049-agy-failure-reasons.test.ts`), then one (`bugfix-1880-codex-binary.test.ts`). The
  architect had one commit made for this, from PR #2297: `CODEV_TEST_LOADED_MACHINE=1` gives POSIX the longer limits Windows
  already has, for one run; the default is unchanged. It is cherry-picked here and set for porch's
  checks from the next step on.
- **Main merged again** (#2291, the framework cache) before the command line phase's checks, so the steps left run on the merged tree.
- **The command line phase's first run failed on one test, whose clock was wrong.** `bugfix-2193-clean-stop.test.ts` ("waits, when it
  stops, for the close of a connection a reconnect let go a moment before") timed an old connection's 1.5 s from the stop, but
  that wait starts at the reconnect. So any new sign-in slower than 50 ms failed it, alone too (one run in three). Measured: sign-in and
  stop together took 1.50 to 1.58 s in five runs of five, the sign-in 25 to 395 ms of it. Fixed here, in the test only: it times from the
  reconnect, and no limit is longer. With a fault planted in the stop it still fails, unless the machine is so busy that the new
  connection's close takes as long as the old one's.
- **Its second run failed on `bugfix-1871-cloud-identity.test.ts`** ("invalid_api_key after a successful connect…", #2313), which waits
  for the system to report a file change. At the architect's word the fix from #2294's branch (`c7b6a8d12`, that test file only) is
  cherry-picked here; it leaves this diff when #2294 merges.
- **The command line phase passed on its third run**, after those two test fixes. Main merged again before the next phase's checks (#2302,
  #2307, #2308: no conflict). #2302 changes the afx skill as this branch does, so the skill hashes were generated again after the merge.
- **Main merged a third time** (#2305, one temp folder per test run), before the Attention view phase's checks: no conflict. This branch adds no
  test config, and its tests make their folders through `tmpdir()`, so nothing here had to change for it.
- **The last three phases' checks (Attention view, Tower page, browser acceptance) each passed on their first run**, on the tree with main through
  #2305. All six plan phases have now passed porch's build and unit tests.
- **#2306 (#2295, the Responding count) merged first.** It changes the same read, the same view and the same docs, so main is merged by hand next, before
  the PR is opened: a tracked request has to be left out of both of its counts.

## Review (2026-12-14)

- **Main merged by hand** (#2306 and #2312). The expected trap was real: Tower's two new counts took every open request, so a tracked one would have
  been counted in one of them. It is now in neither, with tests for a tracked request that is answered, unanswered, replied to and dismissed.
- **One fault had no conflict to show it.** The Tower page's menu added tracked rows with `false` for "not waiting"; #2306 had made `false` mean
  "responding". It takes `waiting`, `responding` or neither by name now.
- Two more things the merge asked for on the Tower page: the menu says 0 for a workspace with only tracked requests (it would have shown empty brackets),
  and a card the owner is typing a reply in comes back open, with the words and the cursor, when an answer brings its request back.
- **A tracked request whose reply `main` never got stays in Tracking.** #2306 made a dismissed request wait on the owner; a tracked one comes back only with an
  answer, as the spec has it, and its thread says `main` did not get the reply.
- **PR #2324 opened, and both PR reviews are in.** Codex found nothing in the code and asked for the two requested workflow runs to pass first. Claude approved.
  One of Claude's small points was a real fault, fixed with a test: `afx attention tracked` sorted by a time that is only to the minute, so two requests
  started in the same minute could print in the wrong order.
- **Main merged again, at the architect's word, before the gate** (#2297, the busy-machine test repair). No conflict, and no skill file changed, so the skill
  hashes stand. On the merged tree, main's new guard (no unit test writes a new executable) passes, as do the two test files both branches change and this
  branch's own (8 files, 339 tests), and the type check is clean. This branch adds no test that writes an executable. Its two test fixes stay: #2297 does
  not touch those files.
- **The Windows run on db37f4ed9 failed three of this branch's tests**, all faults in the tests: the Overview count test stored a request under the raw temp
  path (an 8.3 short name on Windows) where Tower keys by `normalizeWorkspacePath`, and two `--workspace` tests named `/w/Two`, which Windows resolves onto
  the current drive. Fixed. Main merged again (#2318, and #2294's cloud identity test fix, the same as the cherry-pick, so that file left this diff). On the
  merged tree the guard and the six files around the fix pass (666 tests), and the type check is clean. Everything else on that head was green: the PR's
  checks, the dashboard run, and the Windows probes, CLI tests and install check.

## PR gate and verify (2026-12-15)

- **The owner approved PR #2324** (relayed by the architect). `porch approve` was run on the first relay. Then main was merged once more at the architect's word
  (#2317 and #2316). Its one conflict was `lessons-learned.md`, with both sides' lessons kept, and every code file merged on its own. On the merged tree
  (`cd1a9c85d`), the dependency builds pass, the type check is clean in codev, workspace-views, web and sdk, and this branch's unit test files pass with
  #2297's guard among them: 1,514 tests in 34 files. The architect read the merge.
- **Verify: the head running.** I built `cd1a9c85d` and ran the Track browser suite (`spec-2299-track`) on a scratch Tower with its own port and folders,
  at phone and desktop width, from the Tower page and from a workspace's tab. I also ran the Machine Manager line suite (`spec-2299-manager-line`) on a
  second scratch Tower with a stand-in Machine Manager. All 5 passed, and nothing was left running. What I saw on the phone pictures:
  - After Track, the request left the list for a collapsed "Tracking 1" group at the bottom, and the Attention count fell from 3 to 2.
  - The next answer brought it back under Requests, marked "Tracked", with its earlier exchange folded and Track and Done both there.
  - The line test pressed Track while the Machine Manager was stopped. The line was held, reached the Machine Manager once it ran, and the command the
    line ends with printed the thread in its terminal.
- **On `cd1a9c85d` one check was red, and no test failed:** the macOS CLI job's build ran out of memory in `build-workspace-views.mjs` before any test,
  as it had on another branch the day before. That is now #2332. At the architect's decision this record is the new head, with its own first run of every
  check, and there was no re-run.
