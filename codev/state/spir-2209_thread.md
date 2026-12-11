# spir-2209: the Attention tab

## 2026-12-11 · specify: draft

Read today's Decisions tab end to end (file, parser, lint, splice, notice, both pages, VS Code, CLI).
What shaped the spec:

- There are **two** Decisions tabs: each workspace's dashboard and the Tower page. Both change.
- A question today goes in the ruling's slot, so it locks the item until the hub lifts it out by hand.
- The counts disagree: the Tower page counts items with no word yet; the dashboard and
  `afx machine decisions` count everything under `## Open`. The spec picks the first.
- Trap for whoever builds it: the page skips a document whose `version` (a hash of the file) is
  unchanged. Threads kept outside the file must feed into it, or answers never reach an open page.
- Main recommendation: threads in global.db, so a question and its inbox message are saved in one
  transaction and the hub's file keeps its writers.
- The Work tab already has a "Needs Attention" list; raised as a choice for the owner.
- #1970 (count in the overview and the Cockpit) is not built, so this absorbs it. #1891's rules and
  lint already are.

## 2026-12-11 · specify: review round 1 (the only one)

Codex and Claude both asked for changes; all text-level, nearly all taken. The ones that changed the
design: a question is quoted line by line in the message so it cannot forge the message's frame; the
hub's `QUESTION <id>:` notice keeps its form; the kind filter is cut (the groups do it); the claim
that builders cannot answer is narrowed, since Tower cannot verify who sent an answer.

## 2026-12-11 · spec approved; plan drafted

The owner approved the spec in the Decisions tab (main-228), with all five recommended choices. Six
steps; step 2 is the first that works end to end on a phone. Found while planning:

- The decisions document's `version` is also the paging key for another Tower's read, so that read
  keeps the plain parse; the threads are laid over only what the pages get.
- `afx workspace remove` must remove threads too, or a new workspace at the same path shows old ones.
- A test requires database step numbers to run without a gap, so ours is the next free on main.
- The Tower page refuses a whole list holding a problem code it does not know, so an unknown kind
  travels as `kind: 'unknown'`, not a new code.

## 2026-12-11 · plan: review round 1 (the only one)

Codex asked for changes, Claude commented; every point taken. Codex was right that removing threads
with their workspace contradicts the approved spec, so it left the steps and is a question for the
gate.

## 2026-12-11 · waiting at plan-approval (decision main-230); a test hazard

Until the fix for issue #2221 (a unit test that signals real processes) is on main and merged here:
`packages/codev/src/agent-farm/__tests__/tower-terminals.test.ts` sends a real SIGTERM to whichever
of process ids 1000-1007 exist. Never run that file by itself, and exclude it from any unit run I
start myself: `--exclude='**/tower-terminals.test.ts'`. Porch's own check is the exception. In CI, a
Unit Tests job that dies there with "Worker exited unexpectedly" and no failing test may be re-run
once, named in the PR. Not ours to fix in this PR.

## 2026-12-11 · plan approved (main-230); the build begins

The owner approved with no comment. Settled: removing a workspace removes its threads; the three
additions; database step 30 (main is at 29, at 34fdb6da4). No route for a phone: screenshots only.

Standing rules from the architect for the build:

- No per-step code review (the trial); the PR rounds carry it. Stop at the `pr` gate.
- Screenshots at 390 x 844 after steps 2 and 5, as files in this folder, paths to the architect; only
  the pages: no machine path, load or name.
- Until their fixes merge, never run `tower-terminals.test.ts` or
  `bugfix-1901-tower-start-unresponsive.test.ts` by themselves, and exclude both from any unit run I
  start (issue #2221, PR #2222).
- A Tower e2e setup failure with a 401 or a refused connection (issue #2219, PR #2223) may be re-run
  once, named in the PR.
- Before the PR: dispatch `dashboard-e2e.yml` and the Windows workflow on this branch.
- Hold heavy runs while the one-minute load is above 30. Choose nothing in a limit or account dialog.

## 2026-12-11 · step 1: questions and answers, in Tower

Built and tested: the table (database step 30), the ask, answer and thread routes, the message to
the architect, `afx attention answer` and `show`. `attention.e2e.test.ts` runs the whole path on a
scratch Tower with stand-in architects: question out through the inbox's gate, held while the input
box holds a half-typed line, the answer command, the answer on the item, the file unchanged; and
again with the hub's terminal stopped. CI does not run that suite, so the PR says it ran here.

From the architect since the plan:

- The database step: issue #2225 (a shell on the machine page) needs one too. Whichever PR reaches
  main first keeps 30; the other takes 31 at its last merge of main. Settle it then and say which.
- PR #2223 (test Towers' ports, issue #2219) is merged here, so a 401 or refused connection in a
  Tower e2e setup is now a real failure.

## 2026-12-11 · step 1 passed porch's check; main merged again

The first check failed four tests. Two pinned what had changed: the database step (29 to 30) and
the time on a pasted entry (it now carries its instant). Two ran out their 5-second limit while the
machine's load was 18 to 50 (`bugfix-1455-pr-create-concept`, gitea's 200-shaped answer;
`forge-jira-preset`, auth-status). Both pass alone; they go in the PR as slow under load.

Merged origin/main at 938f09887: the terminal-size work (PR #2213) and the fix that stops tests
signalling processes they did not start (PR #2222). Main is still at database step 29, so this
branch keeps 30. With PR #2222 in, the two test files I was told to leave out are safe to run.

From the architect: message only at a gate, at a blocker that needs a word, or at completion; notes
like these and flaky tests go in the PR body.

Step 2 so far: the box and the thread on both pages and in VS Code (committed, unit tests pass); a
held question says why in words ("main is not running"). The browser tests for it are written and
committed, not yet run. Step 3's kinds are committed too, ahead of step 2's browser run, since the
two touch different files.

## 2026-12-11 · step 2's browser tests ran

First run on scratch Towers (own ports and folders, stand-in architects), after a build:

- `decisions-tab.test.ts` (port 14101): 20 passed, the six new ones among them: asking twice and
  seeing both answered out of order beside a half-typed ruling, then ruling, at 390 and 1440; a
  connection dropped while asking, then asking again, recorded once; no architect, no box; each of
  the four kinds; an unknown kind.
- `spec-2045-machine-view.test.ts` (Machine Manager config, port 14103): 30 passed, 4 skipped
  (screenshot tests, which run only when asked for). The new ones: asking from the Tower page at
  both widths, and asking under Codev Cloud's path prefix.
- No processes were left over after either run.

The screenshots for the architect, at 390 and 1440 on both pages, first showed the Tower page's
Machine Manager pane at desktop width, which prints the machine's node path. The screenshot step
now takes only the tabs. Looked at all ten: no machine path, load or name.

## 2026-12-11 · two changes the architect asked for after the screenshots

1. **The Ask box is one row when empty and grows as he types** (the Comment box is unchanged). The
   height is measured in script, not left to CSS `field-sizing`, which not every phone's browser has.
   The first browser run caught a trap: empty, Chrome measures the placeholder's wrapped lines too, so
   the empty box came out two rows high. An empty box now keeps its natural one row, and the
   placeholder is shorter ("A question before you give your word") so it fits on a phone. A browser
   test at 390 checks one row empty, taller with four lines, back to one row when cleared.
2. **The Tower page's tabs wrapped at 390** ("Machine" alone on a second line). Main does this too:
   main's tab-row CSS is the same, it allows the wrap, and the "N asking" count (Issue #2060) makes the
   row too wide. Measured at 360 with both counts: 396px of tabs for 352px of room. At phone width the
   tabs' side padding, font and count chip are now a little smaller, and the existing 360px test now
   also asserts that the four tabs sit on one line. The PR will say this predates the branch.

Porch's step-2 check failed one test that this branch does not touch: `claude-cli.test.ts`,
"readClaudeAuthStatus (scenario 16)", a 5-second timeout at load ~15; it passes alone. It goes in
the PR's flaky list.

## 2026-12-11 · step 3, the four kinds, checked against the plan

The kinds' code was written and committed during step 2 (9d03eb8da), with its browser tests (each kind
ruled; an unknown kind). Checked now against the plan's step 3: every file, and every test it lists, is
there, but for two places that differ from the plan's table and need no change. `grammar.ts` was not
touched: the kind line's pattern lives in `parse.ts`, and the lint uses the same one. The ruling on each
kind, and the refusal on an unknown one, are tested in `decisions-parse.test.ts` beside the parser's
kind tests, and through the route in `decisions-routes.test.ts`, not in `decisions-splice.test.ts`.

One fix: the Tower page's row decided "does this kind show a recommendation?" with its own check, and
said "main recommends …" on an unknown kind, whose card shows no "Recommended". The row now uses the
card's function, with a test for an unknown kind and for a kind newer than the page.

## 2026-12-11 · step 4, groups and one count

**One count.** An item waits while nothing is written under its word line, whatever its kind, a
faulty item included. Every place now gives that number:

- Tower's overview gains `attention: { hasFile, waiting }`, null when the file cannot be read, and
  absent for a stopped workspace (its file is not read) and from an older Tower. It is added per
  request, beside the live agents, from the same parse cache as the Tower page's reads, through a new
  `readOne` that leaves the other workspaces' entries alone.
- The dashboard's tab ("Decisions" with the number beside it, from that field), the workspace tab's
  heading ("3 waiting"), the Tower page's tab and its Overview ("Decisions · 3 waiting"), the
  workspace row ("3 waiting on you"), the Cockpit entry (the number, "no file", or "not read"; nothing
  when nothing waits or the Tower is older), `afx machine` ("decisions: 3 waiting") and
  `afx machine decisions` ("(3 waiting)").
- That last one was a small bug: it printed "2 open" for a workspace with one item waiting and one
  ruled but not yet closed. Fixed here.

**Groups.** Operational, Tasks, Decisions, Information, and last "Unknown kind" (the spec does not
place an item of a kind the page does not know; it goes in a group of its own at the end). One
function in `workspace-views` groups both pages. A group's number is what waits in it; on the
workspace's tab an item ruled but not yet closed stays in its group, uncounted. The groups are
`role="group"`, not sections: a section named "Decisions" inside the Tower page's "Decisions" region
would have been a second region of the same name.

**The workspace menu** on the Tower page shows when two or more workspaces have something waiting. It
is not remembered; a row the Overview sends the owner to clears it; a chosen workspace with nothing
left shows everything again. The notes about unreadable files are never narrowed.

**Timing.** On the built code, the overview's added work over 200 warm reads of a file with 20 open
items and 400 ruled lines: median 0.08 ms, 95th percentile 0.13 ms; the first read after the file
changes, 4.5 ms. The rest of the route is the same rehydrating read as before, which now hands back
its terminals too. The plan's limit was 2 ms.

**Caught in the browser.** At 360 px the longer chip ("2 waiting on you" in place of "2 decisions")
pushed the Overview's Workspaces table 23 px past the page, which the existing 360 px test caught. At
phone width the table's cells are now narrower and a figure column's heading may take two lines (its
figures never do); measured after, the table fits with room for a two-digit count.

The word "Decisions" on the tabs and headings stays until step 5.

Porch's full run caught one suite I had not run: `overview-agent-state.test.ts` mocks the terminals
and instances modules whole, without the two helpers the overview route now calls, and every request
came back 500. Its mocks now carry them (a workspace with no terminals, so `attention` is not read
there). In the same run, four unrelated files timed out under load and pass alone: `consult.test.ts`
(the stub claude's `--version`), `forge-jira-preset.test.ts`, `spec-1229-pr-state.test.ts` and
`bugfix-2137-git-argv-limit.test.ts`. They go in the PR's flaky list.

## 2026-12-11 · step 5, the rename

**What a person reads says Attention.** Both tabs' labels and headings, the Tower page's tab and its
Overview block ("Attention · 3 waiting"), the links to an item ("Open main-14 in shop-api's Attention
tab"), the empty state ("Nothing needs your attention."), the reading and failure notes ("Reading
what waits on you…"), VS Code's Cockpit entry, its tooltip and click title, the panel's title,
"Codev: Open Attention", the arrange notice, `afx machine` ("attention: 3 waiting") and
`afx machine attention`'s heading, the commands' help and messages, Tower's log lines, and the
heading of a newly created file ("# Attention: what waits on the owner — …"). `## Ruled` shows as
"Closed" on the workspace's tab. The sentence `afx attention init` gives for the main architect now
names all four kinds. The Work tab's "Needs Attention" list is now "Pull requests and builders"
(choice 8), with `codev doctor`'s and the PR-gate audit's warnings that name it.

**What a program reads keeps its name, and the old names work.** `afx attention` and
`afx machine attention` are the commands; `decisions` is an alias of each (commander's `.alias`), so
`afx decisions init`/`lint` and `afx machine decisions` are the same commands, with no notice. The
file, its setting, the routes, the tab's id (`?tab=decisions&item=…` and the remembered tab), VS
Code's ids (`codev.openDecisions`, `codev.decisions`, `cockpit-decisions`), the peer read and the
`--read-decisions` grant are unchanged. "Decisions" stays as the decision kind's group heading, and
"Decisions file" where it means the file.

**The check (S11).** `spec-2209-names.test.ts` reads the sources of both pages, VS Code and the
commands with the TypeScript parser, plus `tower.html`'s scripts and markup and the extension's
manifest, and fails on any string, template text or JSX text that calls the tab Decisions or sends a
person to an old command. One text is kept, with its reason (the decision kind's group heading). A
mutation check (putting "Decisions" back on the Tower page's tab and the workspace tab's heading)
failed it on both, at the right lines. The same file runs `afx decisions init`/`lint` and
`afx machine decisions` through the CLI's parser and checks they call what the new names call, with
the same options and nothing printed; the built-CLI suite checks the two print the same.

Template and protocol doc section 4 changed together (a test pins them equal). The rest of the
protocol doc, the roles and the skills are step 6.

**Checked.** Unit suites: workspace-views 351, apps/web 1566 (1 skipped), apps/vscode 2224 (1
skipped), and every changed codev test file; tsc clean in all four. Built CLI: old and new commands
print the same (5 passed). Browser, on scratch Towers: the Attention tab suite (port 14101, its own
folders) 48 passed, 1 skipped; the Machine Manager suites (port 14103) caught three tests still
naming the tab, fixed, then 22 passed on those files and 34 passed, 2 skipped on
`spec-2045-machine-view`. No processes left over.

**The second set of screenshots** (16, at 390 × 844 and 1440 × 900) is in
`tmp/2209-screenshots-step5/` in this worktree, not committed: the Tower page's Overview (ending below
the Attention block, so no machine figures or sign-ins), its Attention tab with all four kinds,
an item open with its questions and the Ask box, and the workspace's tab from its top (the "Attention
4" tab, its heading, the operational and task cards) down to information and "Closed". The Tower
page's tab row is on one line at 390, and an empty Ask box is one row.

## 2026-12-11 · porch's check, and four "say it once" changes from the architect

Porch's run of the full codev suite after step 5 failed one test: `afx machine status` prints
`attention:` now and one expected line still said `decisions:`. Fixed; that file passes (23).

The architect, after the step 5 screenshots (their own calls, drawn from the owner's words about
extra labels and buttons):
1. **The kind is said once.** Inside a group, a Tower page row no longer repeats the kind word and a
   card no longer carries a kind chip; the group's heading says it. The Overview list, which is not
   grouped, keeps the word. An unknown kind is still named on its card, in its note (S7).
2. **One password line per task card**, above the Ask box and the Comment box, in place of one under
   each. The spec said "under both boxes"; the review will name this.
3. **An only word is chosen already.** On a task or information item that offers one word (`seen`),
   the form starts with it chosen, so one press of Submit gives it; Clear choice still takes it away
   and typing a comment does not bring it back. A decision's word is never chosen for the owner,
   even its only one. It lives in `freshDraft`, the draft an item's first edit starts from, so an
   untouched card holds no draft and nothing is "unsent".
4. **Rows alike at phone width.** The Overview line's kind and age are one unit; at 600 px and below
   it, and a Tower page row's details, take a line of their own at the left under the question.

Checked: workspace-views 354, the web machine tests 567, VS Code's workspace views 34; browser,
the Attention tab suite 48 passed, 1 skipped, and the Machine Manager suites 81 passed, 2 skipped,
1 failed. That one is **flaky and predates this branch**: `spec-2041-machine-tab.test.ts`, "Machine
shows load, memory, …", compares the page's memory line with a second read of the live machine, and
the macOS memory-status percentage moved between the two (66% read, 65% and 67% shown). Its file
passed on the rerun (8 of 8). For the PR's flaky list. The screenshots were taken again with the
four changes in and replace the set in `tmp/2209-screenshots-step5/`.

## 2026-12-11 · step 6, the instructions in both trees

**The protocol** (`decision-protocol.md`, twins byte for byte) is now "The Attention tab: one file,
one hub". Section 1: the first line of an intake message names the kind (`DECISION`, `TASK`,
`INFORMATION`, `OPERATIONAL`), the kind line in the item is what counts, and `CLEARED` and
`WITHDRAWN` close an item without the owner's word. A new section 2a has the four kinds (what each
is, its word line, what closes it), the kind line, the lint's table by kind, the word labels, and
"a task never asks for a secret through the tab". The worked examples gain one of each new kind: a
task (`web-9`, sign in to the app store, where the sign-in goes and "type nothing from it here"),
information (`ops-8`, a load test's results, `seen`) and an operational item (`ops-7`, the nightly
backup, `retry`/`wait`), with the `## Ruled` line a `CLEARED` would leave. Section 3: the notice's
header, a comment with no word read as a question or a ruling, a task's `done` checked by its
architect, `CLEARED`/`WITHDRAWN` recorded as one line each. Section 3c is now two routes: the Ask
box (straight to the item's architect, the message exactly as Tower sends it, `afx attention
answer` with a file or in quotes, corrections, second questions, refusals, what the owner sees
while waiting, 10,000 characters), and the hub's old relay for a question that reaches it another
way. 3d: a rewrite keeps the tab's questions.

**The rest.** `agent-farm.md` (both trees): `afx attention init`/`lint` (old names said once),
new `afx attention answer` and `afx attention show` sections, `afx machine attention` and its one
count (`attention: N waiting`), the lint's kind checks, and the Decisions tab section rewritten as
the Attention tab, with a Questions paragraph saying the file is no longer the only state.
`afx workspace remove` now names the questions and answers among what it removes. The architect
role (both trees): raising each kind, `CLEARED`/`WITHDRAWN`, checking a task's `done`, answering
with `afx attention answer`. The `afx` skill (all four copies, identical): a new `afx attention`
section, the machine read renamed. `arch.md`: the `attention_thread` table (migration v30), the
Attention View with kinds, questions (routes, `withThreads`, delivery state, the peer read stays
plain) and the one count, and the Tower page and VS Code arrange notes renamed. The VS Code README,
the cockpit harness README and `docs/workspace-views.md` say Attention.

**Fixed in place: the VS Code cockpit harness** (`cockpit-verify.mjs`, run by hand, not in CI) had
four checks this branch made stale: it filtered Tower's log for "Decisions notice" (step 1 made it
"Attention tab message"), expected `afx decisions init` in the empty state (now `afx attention
init`), and read the panel's count as "2 open"/"3 open"/"0 open" (now the one count: "1
waiting"/"2 waiting"/"0 waiting", since the fixture's `web-1` already has its word). Updated, and
it now runs `afx attention init`. My state note had called the first one pre-existing; it is not:
main's log line was "Decisions notice delivered → main @". Syntax checked; the harness itself was
not run (it drives VS Code).

**Tests.** `decision-protocol-doc.test.ts`: every example of each kind parses, passes the lint with
the starter word list and no relative link, and takes its word with the hub told; section 2a's word
table rows and the lint agree; the tab's group order and word labels are read from the page's own
`kinds.ts`, and the no-secrets line from `AskForm.tsx`; the question message in 3c is byte for byte
`formatUserViaAttentionTabMessage(questionMessage(…))` at its own timestamp; the answer commands are
the one the message gives; and both trees' `agent-farm.md` and role, the four skill copies and
`arch.md` say what S17 asks. `spec-2209-names.test.ts` now reads these 14 documents and fails on the
old tab, panel or command names except on a line that says it is the old name. A mutation (a broken
question line and a task word of `ok`) failed four tests at the right places.

The skill's new version is added to the shipped skill history (`generate-skill-hashes`), as
`skill-refresh.test.ts` asks, so `codev update` recognises it as a shipped version. Every other
codev test that reads these files passed: 37 files, 890 tests. The build passed.

## 2026-12-11 · review: the document, and what goes in the PR

Main has not moved since the last merge (0d7579907), so there is nothing to merge, and the database
step stays 30. PR #2232 (Spec 2225, a shell on the machine page) is open and also needs a step;
whichever PR reaches main second takes 31.

- **The Tower page's script**, built from main at 0d7579907 and from this branch:
  - `index-*.js`: 1,318,165 → 1,325,535 bytes (+7,370). Gzipped: 391,194 → 393,414 (+2,220).
  - CSS: 67,983 → 69,409 bytes (+1,426). Gzipped: +231.
- **Dispatched on the branch:** `dashboard-e2e.yml` (run 48861767993) and the Windows workflow
  with the full suites (run 48861772709).
- **Temp-file check:** `scripts/tmp-residue-check.mjs` passed.
- **Screenshots:** ten of the step-5 set (eight at 390 × 844, two at 1440) are committed beside the
  review, in `codev/reviews/2209-attention-tab-the-decisions-ta/`, for the PR body. I looked at each
  first: only the pages, with stand-in architects and invented items.
- **The review document:** each criterion with the test that decides it, the deviations, both
  consultation rounds, and five lessons routed to the cold archive. Two gaps are named there: the VS
  Code cockpit harness was not run, and #1970 can close with this PR.

## 2026-12-11 · PR #2233, round 1, and a browser failure on Linux

Codex and Claude both asked for changes:
- **Codex:** run the VS Code cockpit harness. Not run: its default mode downloads a VS Code server,
  which needs the owner's word, and its checks do not ask a question yet. It goes to the architect
  with the gate.
- **Claude:** the harness still expected the Work heading "Needs Attention". Fixed, with two of its
  notes: the message size is measured at the widest question number, and an empty `**Kind:**` line
  says so on the card and in the lint. Two notes rebutted, two named as follow-ups (rebuttal file
  `2209-review-iter1-rebuttals.md`).

Every PR check passed, and so did Windows with the full suites (run 48861772709). The dispatched
browser workflow (run 48861767993) failed one test: on Linux Chromium the empty Ask box's hint wraps
and was cut off in a one-row box. An empty box is now as tall as its hint (one row wherever it fits),
measured again when the width changes. A new test forces the wrap with wider letters, and failed on
the old sizing at the assertion CI failed on. On scratch Towers, after a build:
- the Attention tab suite: 52 passed;
- `spec-2045-machine-view`: 32 passed, 4 skipped (screenshots);
- workspace-views: 355 passed.

No processes were left over.

The re-run on Linux (run 48867919593) passed the new wrap test and failed one assertion in the
first: four typed lines were expected to be two rows taller than the empty box. With the hint in
two rows that missed by rounding (90 against 90.4). Four lines are now expected to be more than one
row taller, which holds for a one-row or a two-row hint. Checked locally both ways: as is, and with
the wrap forced by wider letters (a temporary switch, not committed). Both pass.

## 2026-12-11 · the architect's integration review: three fixes

The browser workflow passed at 9ea4c3227, the gate was requested, and the architect's own Codex
review asked for three changes. I agree with all three:

1. **The id in the answer command is quoted** (`shellWord`), here and in the CLI's own suggestion.
   Five hostile ids round-trip through `/bin/sh` as one word with nothing run. Unquoted, all five
   tests fail.
2. **Respelling on Windows settles a duplicate question.** Its answers go under the canonical copy's
   number. A copy on another item is dropped with its answers, and reported. Four new tests fail on
   the old code.
3. **The card and Tower's refusal say who could not be asked**: "Neither web, whose item this is, nor
   main is an architect in this workspace". The id rule now lives once in `workspace-views`.

The architect's word on the VS Code harness: leave it unrun, no download; it goes to the owner with
the PR. On the database step: v30 if this merges first; the architect will say if PR #2232 lands
first. After the checks pass on the new head: the Windows suites once more on it, then tell the
architect, and stay at the gate.

## 2026-12-11 · verify: the PR's head running

The owner approved the `pr` gate (RULED main-242: approve, 22:03 UTC, relayed by the architect).
The architect did not ask for the owner's verify-approval.

What I ran, on the head 8b8491ab8 (6ca9c61d4's code plus porch's records), built fresh: `npm run
build` in packages/codev, whose build stamp names 8b8491ab8. Each run had its own Tower on a port of
its own, with its own agent-farm folder and socket folder, never 4100:

- **`attention.e2e.test.ts`, the real path on a real Tower: 4 passed.**
  1. A press of Ask reaches the architect's terminal as a message, and `afx attention answer`
     puts the answer on the item.
  2. A question waits while the architect has a half-typed line, and is delivered once the line
     is gone.
  3. The command refuses, in words, what it cannot answer.
  4. With the hub's terminal stopped, another architect's item still takes a question and its
     answer.
- **`decisions-tab.test.ts` in Chromium: 22 passed.** The workspace's Attention tab: the four
  kinds, each with its word; Ask and answers on a card; the empty Ask box fitting its hint on a
  phone; "main is not an architect in this workspace" where nobody can be asked; rulings,
  stamps, images, and the tab at phone width.
- **`spec-2045-machine-view.test.ts` in Chromium: 32 passed, 4 skipped** (the same four as on
  main). The Tower page's Attention list by kind, the Overview's counts, and the rest of the page.

What I saw: every test passed. The Windows suites (run 48878235053) and the Dashboard E2E workflow
(run 48878240225) passed at 6ca9c61d4, and every PR check passed there. Afterwards, no stray
process of mine was running.

Then PR #2231 (the program icons) merged to main, and I merged main in at 43d6cdc61. The one conflict
was in `apps/web/src/index.css`, where both sides only added: this branch's `.tab-count` and main's
comment for the icon. I kept both. Both sides had edited the afx skill, so the merged skill's hash was
regenerated (2dee2d7bb). The script reads git history, so it has to run after the merge is committed:
run before, it dropped main's newest hash. On the merged head, built fresh: the sdk (624), workspace-views
(359), web (1592), VS Code (2224) and the affected codev tests (198) all passed. The Attention tab
browser suite (52) and the Tower page browser suite (32, 4 skipped) passed too.
