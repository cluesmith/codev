# aspir-2294: a Stuck item for each stuck terminal (#2294)

## Specify

Read before writing: how Tower judges a terminal stuck today, the landing page's counts, and how a
request (Spec 2269) is drawn.

- **The count the owner means** is most likely "N asking", on the Workspaces tab, each workspace row and
  the Overview's table. It counts live architects and unfinished builders whose state is "needs input".
  The other number, "N waiting on you", counts decisions and requests and never counted terminals.
  Proposal: remove "N asking" everywhere, keep "N waiting on you", and let the Attention number include
  Stuck items.
- **The judgment is split today**: the served state, the "no input box" check and the stuck notice each
  decide alone, though they share words. The spec makes it one function with three readers.
- **Two parts of the issue disagree.** It asks for the conversation view first where the harness has
  one, and for one press that lets the person act. The conversation view cannot answer a dialog, so the
  spec shows the terminal first with the conversation one press away. Asked the architect.
- **Age**: the served "since" is the session's last output, so any redraw restarts it. The spec asks for
  the time Tower first read the cause.

### After the reviews and the architect's answers (2026-12-14)

Both reviews (Codex, Claude) asked for changes; every point is in the revised spec.

- **Settled by the architect**: the terminal opens first; "N asking" goes, with nothing in its place;
  Stuck is its own number with its own word, not part of Waiting (this replaces the proposal above).
- **"Needs input" outlives the prompt** in two cases: an approved long command (#1851) and a refusal in
  the dialog. The narrower judgment applies to the item, the notice and the state word, so #1851 is fixed
  here.
- **Clearing an ask is strict**, because going too early is the worst failure: the input box seen on two
  complete frames at least 1 s apart, and never with a dialog or panel up. An item can stay about 20 s
  after the answer. It relies on the box reading as #2290 corrects it, so **this does not merge before
  #2290**. The render gate and the delivery path are not changed.
- **Age, corrected**: at the first reading it is the screen's last output, then it is remembered in
  memory. "When Tower first read it" would have shown 0 minutes for a dialog nobody was looking at.
- **No item for a finished builder**: nothing could clear it but a cleanup. An exited terminal can only be
  stuck on held messages.
- **Recording**: the repo has real Claude Code output for a prompt approved, none for one refused. The
  architect allowed one short recording, only with the 1-minute load under 30. Not made yet.

## Plan

Seven phases, commits on one pull request: the judgment, the reads, the answered ask (#1851), the shared
view with the workspace page and the Cockpit, the landing page's items and counts, the session opened in
place, the browser proof and documents. Server first, so that every screen is drawn from real records.

Choices a reader may wonder about:

- **The notice's words move to their own module** (`held-words.ts`). The judgment needs them, and the
  mailbox wiring needs the judgment's rule, so one of them would otherwise import the other in a circle.
  The notice's text must not change by a character: nine existing test files stay as they are.
- **A remembered dialog does not end on a half-drawn frame.** Opening the terminal on a phone resizes it,
  and the whole dialog is drawn again. Without this the item would blink out and come back with a new age.
- **"Past its ask" is held with the report, in the state store**, not in a side table. The state word and
  the conversation view read the same entry, and any new report starts it clean.
- **No timer.** Screens are read when a page (or, later, #2296) asks. With only VS Code open, the word
  after an answered prompt changes at its next read.
- Phase 3 waits for #2290; phases 4 and 5 build on #2295's words. If either has not merged when its phase
  starts, its branch is merged into this one and the pull request waits for it.

### After the plan's reviews

Codex: approve, no issues. Claude: comment, six points, all checked against the code and taken:

- The page's other tabs read every 15 s, but two causes need two readings to clear, so a number could
  stay 30 s. They now read every 5 s while something is stuck. The spec's sentence says so too.
- The state word costs no query of the message store; only the reads that return records make the one.
- The overview's number is judged outside its cached build.
- #2290's recorded panel screens exist on its branch; the plan checks for them before phase 3.
- `openSession` gets the whole record.
- The browser suite needs a workspace with a decisions file; its driver is in the plan now.

Also offered: the answered ask (phase 3) as a pull request of its own. Not taken, since the architect
asked for it here. It is the named way out if #2290 is much delayed, and then the architect's decision.

## Phase 1: one judgment

`stuck.ts` decides; the state word, the notice and the item read it. `held-words.ts` holds the notice's
words and the one rule for when a hold is called stuck. The notice's text was captured in 22 snapshots
from the code before the move, and they pass on the code after it. The nine notice test files are
unmodified.

Where the code differs from the plan, or settles what the plan left open:

- **The reads of a workspace and of the machine are in `stuck-terminals.ts`**, not in `stuck.ts`. They
  need the lists of live agents, and those need the judgment; in one file the two would import each other.
- **An ask with no detail counts.** Claude Code's `permission_prompt` notification says only that input is
  needed. Only an ask that says it is of kind `other` makes no item.
- **One state word is corrected beside the plan.** A builder at a gate whose process has exited, with a
  dialog as its last screen, was served "needs input". It is now "blocked", as any exited terminal's last
  screen is ignored elsewhere.
- **A shell's item does not repeat the notice's remedy** for an app Tower does not know, which tells the
  reader to name the agent's harness. A shell has none; the item says where to read the messages.
- **A test that moves a recorded screen must resize first.** The recordings have different sizes, and one
  drawn at the wrong size reads as no input box.

## Phase 2: the records in the reads

The machine's decisions read, a workspace's decisions document (all four answers that carry one) and its
overview now say what is stuck. The document's `version` covers it, so a page that polls learns of an
item that came or went. Each is optional: absent means an older Tower, or a read for another Tower,
and an empty list means nothing is stuck.

- **The records travel beside the thread reader**, not in it. A reader answers from the database at once;
  the stuck read asks for the workspace's terminals and is awaited.
- **The read for another Tower carries none**, as it carries no requests. They are laid over the page's
  own read after that one is made.
- **Cost, with 40 terminals in four workspaces and something stuck in every way:** one query of the
  message store, no process, and about 10 ms for the whole read (median of 60, three times).
- `afx attention lint` now reports an id beginning `stuck.`, as it does `request.`.
- Tests run through Tower's own request handler, not the functions behind it.

## Phase 3: an answered ask stops counting (#1851)

Claude Code reports nothing when a person answers its prompt. The judgment now reads the input box of an
agent whose last report is an ask, and tells the report store what it saw. Two readings at least a second
apart that find the box back, none of them in the first five seconds after the report, end the ask. One
reading without the box brings it back.

- **#2290's branch is merged into this one**, because the reading relies on its fix: a command echoed
  above an open panel is not the input box. This pull request waits for that one.
- **The reading asks for more than #2290's does.** An empty box counts only when the screen does not end
  in a dialog's or a panel's footer. When the box cannot be read with confidence, the ask stays.
- **Idle takes the same proof as the box.** A draft in the box says nothing about what the agent does, so
  it neither proves idle nor, once idle is proven, turns the word to working.
- **An ask of kind `other` is left as it is**, as the spec has it.
- **Nothing in the render gate or the delivery path changed.**
- **A real recording:** one short Claude Code 2.1.346 session on a scratch Tower, made with the
  repository's capture script, its permission prompt answered No. It shows the fault as reported: the
  last state Claude Code gave is "needs input", with the agent back at an empty box. The rows were read
  in full before it was committed, and nothing was left running.
- Only a read corrects the word; there is no timer. With only VS Code open, it changes at the next read.

## Phase 4: the Stuck group in the shared view, the workspace's page and the Cockpit

#2295's branch is merged in, as the count joins its one list of words ("3 waiting · 2 stuck · 1
responding"). This pull request waits for that one too.

- **The card has Open and nothing else to press.** Why and what to do are Tower's words, drawn as text.
  Its age keeps counting while nothing else on the page changes.
- **Open on a wide screen, for an architect:** its terminal is the left pane, beside the Attention tab.
  Selecting its tab the way a builder's is selected would leave the right pane blank, so Open selects it
  in its own pane, opens that pane if it was collapsed, and puts the cursor in the terminal.
- **The number is shown only where the tab lists the items.** With no decisions file, or one that cannot
  be read, the workspace's own page and the Cockpit list none and say no number. The landing page does.
- **Tests on a newer Node:** some dashboard test files fail here on Node 26, whose own `localStorage` is
  undefined. With `--no-experimental-webstorage` they pass.

## Phase 5: the landing page lists and counts stuck terminals; "N asking" is gone

The Attention tab has a Stuck group above all others: every running workspace's stuck terminals, with or
without a decisions file, and the Machine Manager's. The Overview puts them first too. The Workspaces
label, the workspace rows and the Overview's table no longer say "N asking", and nothing stands in its
place; an agent's own row still says what it asks.

- **The number is right on every tab.** The decisions read used to stop off Overview and Attention. It now
  goes on there every 15 s, and every 5 s while something is stuck, so a number whose cause has cleared is
  gone within 20 s. A hidden page still reads nothing. The waiting count keeps #2250's rule: whichever
  read answered last gives it.
- **The Machine Manager's Open** shows its own pane, with the Machine Manager chosen in it where a machine
  shell was, and the cursor in its terminal. A page showing the tabs alone opens the pane's page beside it.
- **A workspace's terminal has no Open here yet:** that is the next phase.

## Phase 6: the session opened in place on the landing page

Open on a stuck agent shows its live session in the Attention tab, in place of the list: a header with
Back, the workspace and agent and why it is stuck, and under it the same terminal and conversation view
the workspace's own page shows, through that workspace's own routes.

- **The terminal shows first, always.** A conversation view remembered for that agent is not used here,
  and what is chosen here is not remembered.
- **Nothing happens by itself.** The header says when the terminal is no longer stuck, or its session has
  ended or been replaced; the person goes back when they choose.
- **The list stays behind it, hidden,** so a half-written comment survives. The browser forgets where a
  hidden list was scrolled to, so the position is put back by hand, and the focus goes to the Open that
  was pressed.
- **On a touch screen the terminal does not take the cursor,** which would raise the keyboard over the
  screen the person came to read.
- **A page showing the tabs alone, with no Machine Manager pane,** now hands the bundle the conversation
  view's setting events too: before this there was nothing on it to use them.
- **Bundle size, this phase:** the script from 1,286.0 kB to 1,289.3 kB (383.7 to 384.9 kB compressed), the
  stylesheet from 85.1 kB to 86.7 kB (14.9 to 15.1 kB).

## Phase 7: the browser proof and the documents

Six browser tests on a scratch Tower, phone width first, then desktop: an agent at the account dialog, one
at a permission prompt it reported, and one at a panel with a message held. They pass, and their 16
screenshots are in the review's folder. Writing them found four things:

- **Back put the list one text line away from where it was left.** A text box that fits its height to its
  words measured itself while the list was hidden, and came back with no height. A hidden box now keeps the
  height it had.
- **A third limit of the Stuck item.** The delivery gate reads a command echoed above its panel (`/config`)
  as text typed in the box. A builder there has a late item in the wrong words, and an architect has none.
  The architect's decision: stated here, corrected in the gate by #2310.
- **The browser tests' stand-in agent drew its input box, not its dialog, after a resize.** Real Claude Code
  draws the dialog again, and so does the stand-in now.
- **#2290 and #2295 together left the `afx` skill with no recorded hash,** as each recorded its own version.
  Porch's phase 1 check found it. Any two branches that change a shipped skill will meet the same.

One thing was left as it is: Tower's own four-second notice of an agent with no input box lies over the new
item on a phone while it shows.

## Porch's check of phase 2: a failure that was not this branch's, and a change to the order of causes

- **Three tunnel tests failed in the check, none of them in code this branch touches.** Two depended on how soon the
  operating system reports a change in Tower's config folder, and it was reporting late. They now fire Tower's watcher
  themselves (`c7b6a8d12`, for #2313). The third started its clock too late; its correction is #2299's, taken line for
  line. The second check passed, whole suite.
- **What that cost:** no test now checks what Tower does after a real report from the system's file watcher. #2313 has
  the request to bring one back with the product's fix.
- **An agent's own ask now names it before "no input box found".** The item said "At a permission prompt: Bash ls",
  then changed to the vaguer words once a message had been held for ten checks, though the prompt is what hides the
  box. The architect left the choice here; the spec, the plan and `arch.md` say the new order. At a porch gate nothing
  changed.
- **#2290 is merged, and #2295 is approved.** Both are in this branch.

## Review phase: the review, the lessons, the pull request

- **Main had not moved** since the last merge (#2318), so nothing was merged in this phase.
- **The two test corrections, against main.** The cloud-identity test's change (for #2313) is main's now: #2318 carried it,
  so it has left this diff. The clean-stop test's change is not on main; it is byte for byte the file in #2299's open
  pull request, #2324, so whichever merges first, the other carries nothing for it. `CODEV_TEST_LOADED_MACHINE` is main's
  too, through #2297.
- **#2310's pull request, #2317, is still open,** so the third limit (a command echoed above its panel) stands in the spec, the
  documents and the pull request as written.
- **Two lessons** went to `lessons-learned.md`, under Architecture and UI/UX. Nothing to the hot file.
- **The browser tests again, on the head the pull request opens with:** this spec's six (phone width, then desktop) and
  the conversation suite beside them, on scratch Towers: 71 passed, 15 skipped by that suite's own rules, none failed.
  The dashboard browser workflow was dispatched on the branch and is named in the pull request.
- **The skill hashes** were generated again after the last merge of main: no change.
- **The pull request's review, round 1:** both lanes approved. From Claude's seven notes, three small changes: a
  conversation feed asked for from a second address while held now throws instead of reading from the first's; a count
  is said only above zero, as before; and `judgeState` says that one read holds one `now`. Two corrections to the review
  document. One note rebutted: reading the stuck terminals softly (an empty list on error) would serve "nothing stuck" in
  silence.

## The dashboard's S9, decision A, and main taken once

- **The dashboard run was red on S9, twice** (49416724984, 49420923270). The test wanted "Attention 3"; the page said
  "Attention 3 2 stuck". Reproduced locally with the whole Machine Manager config and a poller of Tower's read: the two
  stub architects (view-alpha, view-beta) were stuck by the rule, `no-input-box` with one held message each, the
  notices of rulings made a few tests earlier. The stub never draws an input box. Run alone, S9 passed: it depends on
  what the tests before it sent.
- **The architect's decision (A):** the judgment stays. An architect with mail waiting and no input box for that long is
  stuck, whoever sent the mail, and the item and the notice keep agreeing. No stub drawn to suit the test either. S9 now
  reads Tower's stuck numbers and checks that every place gives them; a comment says why the stubs are stuck.
- **Main taken once, after Track (#2324) merged** (d6836b86f: Track, the panel fix #2317, Explain #2316), 157
  commits. Conflicts were in the decisions thread and routes, the views' host, the Tower page's list and panel, the
  conversation api's header, two Playwright configs, the views' lint script, the docs and four test files. Each
  side was kept whole. Stuck is the first group, Tracking the last. A workspace with only tracked requests stays in
  the menu at 0, and one with a stuck terminal is counted stuck. Main touched none of `stuck.ts`, `stuck-terminals.ts` or
  `StuckCard.tsx`.
- **Track's change to `findStarvingAgents`** (the owner's lines to the Machine Manager are no held mail for a notice)
  reaches the item's held count too, since it reads the same query, so the item and the notice still agree. The
  no-input-box cause still counts any held mail, as the served state has since #2214.
- **#2317 removed the third limit.** A command echoed above its panel (`/config`) is now read as no input box. The spec,
  `arch.md`, both `agent-farm.md` and the review name two limits, and the browser test opens the echoed panel on the
  phone and `/rewind`'s on the desktop.
- **On the merged tree:** type checks clean for every package; the conflicted and neighbouring unit suites pass (codev
  791 and 369, web 1291, views 522); #2297's guard 7 of 7; the skill hashes unchanged.
- **The whole Machine Manager config, locally, in CI's order:** S9 and S10 (S10 now reads its Stuck group and counts from
  Tower too) passed. The cloud-policy ruling test then failed the same way: it wanted an empty list after the ruling.
  It now checks that the item leaves and the list holds only what Tower has stuck. Run again: 98 passed, 5 skipped
  (the opt-in screenshot tests), none failed. This spec's own six: passed.

## Red on e15a2fc4e: two copies of one rule, and main again for #2333

- **The dashboard was green on e15a2fc4e** (49445544757), first run. Three jobs were red: macOS CLI died building
  ("Reached heap limit", #2332, not re-run as the architect said), and Unit Tests and Windows' unit tests failed on one
  test, the same in both.
- **The test was #2317's own** (`bugfix-2214-no-input-box.test.ts`, "an agent that reported what it asks keeps its
  own words"), and it failed every time here too: a fault of the merge, not a flake. #2317 and this branch had each
  written when an agent's ask names it before "no input box found". #2317 only lets an ask that says what it asks win;
  this branch also let a bare needs-input win (Claude Code's permission notification carries no detail), which says
  only "needs input". Every served state goes through `judgeState`, so #2317's rule was lost for that case.
- **The fix:** one exported predicate, `saysWhatItAsks` in `recognised-screen.ts`, used by `withRecognisedScreen` and
  `judgeState`. A bare ask at a missing box is named by the box, as kind `other` already was. With nothing else wrong, a
  bare ask is still an `asks` item. A stuck-judgment row pins it; the spec sentence, `arch.md`, the review and one cold
  lesson say it. The architect agreed with the fix before it was pushed.
- **Why it got through:** after the merge I ran the suites near the conflicts, not the whole suite. Run whole now:
  codev 749 files and 17,950 tests, web 114 and 2,191 (with `--no-experimental-webstorage`, which this Mac's Node 26
  needs for jsdom's localStorage; CI runs Node 22), views 23 and 522. All pass.
- **Main taken again for #2333** (f3e30264e, the out-of-memory fix for the views build) on the architect's word, so the
  new head's macOS job can build. The merge was clean.

## Main again for #2341 (Explain removed)

- **On the architect's word, before the runs on 67cdc0f73 finished:** a gate on a head that cannot merge is no use to the
  owner. Main 9b143e08e (#2341) conflicted in three places, each resolved by keeping the Stuck lines and dropping the
  Explain ones: `apps/web/src/conversation/api.ts` (the header comment: main's words without the explanation, plus the
  sentence on reading a conversation from its workspace's `base`), `packages/codev/playwright.config.ts`
  (`CONVERSATION_SUITE` is 2136, 2141 and 2294; the 2289 suite is gone) and `playwright.conversation.config.ts` (its
  header names the same three). The files git merged by itself (`stream.ts`, `tower-routes.ts`, the types' index) keep
  no Explain code.

## Main again for #2329 (the account dialog)

- **On the architect's word, before the runs on 730b00680 finished:** main d43e90b4a (#2329) conflicted only in
  `lessons-learned.md`, where both added a lesson at the end of Architecture; both are kept. Git merged
  `recognised-screen.ts` and `mailbox-wiring.ts` by itself: #2329 adds a strict reading of the account dialog and makes
  `screenPeers` public, apart from `saysWhatItAsks` and the stuck judgment. Tower answers the dialog only with the
  machine's own `tower.claudeAccountDialog`, which the scratch Towers of this spec's browser tests do not have.
- **One Testing lesson added for the architect**, from #2320's work: a trial-Tower e2e test starts its Tower from
  `packages/codev/dist`, so rebuild before running one locally.
- **Machine load:** no whole-suite run locally on the architect's word; the stuck judgment, #2317's test and #2320's
  reading tests (156) and `tsc` pass, and CI runs the whole suites.

## Verify: the PR head running, before the merge

- **The owner approved the pr gate** (main-302, "approve", 07:47 UTC, for 4b10207cf), relayed by the architect; porch
  approved it and handed verify before the merge. Porch's two records moved the head to d62f7d969 (status.yaml only).
- **What I ran:** the head d62f7d969 built fresh (`pnpm build`; the views build at 202 MB of its 512 MB budget), then
  this spec's own browser test file, `spec-2294-stuck.test.ts`, through `playwright.conversation.config.ts`, on
  scratch Towers started from that build with homes of their own, never the live Tower: a real Chromium, phone
  390×844 first, then desktop 1280×800. One file, under the night rule.
- **What I saw:** 6 of 6 passed in 2.0 min. On the phone, at Claude Code's account dialog, the Stuck item says what the
  dialog asks and what each choice does, above the eight decisions, and the tab reads "Attention 8 · 1 stuck". Its
  session opened from the item, was answered there, and Back found the list as it was left. At a permission prompt
  the agent reported, answering it in the session took the item away with no further report (#1851). At an open panel
  with its command echoed above it (`/config`, now caught since #2317) and one message held, the item says Tower found
  no input box, what to look at, "1 message is held for it" and Open, and the tab reads "Attention · 1 stuck". It went
  when the input box came back, and the held message was delivered. The desktop run, with `/rewind`'s panel, gave the
  same.
- **verify-approval:** not asked by the architect, so `porch done` records it as not requested.
