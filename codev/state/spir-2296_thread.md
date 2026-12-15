# spir-2296: the Machine Manager is told of Attention changes, and can notify the person (#2296)

## Specify

- **Changes are found by comparing lists, not by hooking writers.** Items are filed and closed by
  editing a file, which passes no Tower route, so a comparison is needed whatever else is done.
- **One held message, replaced, never a queue.** The inbox already has an atomic replace for cron mail.
  A change counts as told only once its message was delivered.
- **The rules are quoted in every message.** A long or new conversation forgets a file it read once;
  a message that carries the rules cannot be forgotten.
- **Channel, decided by the owner (14 December): "For now use web browser tab notifications."** The first
  draft recommended browser push. The spec now builds only notifications from an open Tower page, and
  says plainly that this does not reach a phone. The command names no channel.
- **Found on the way, and missed in the first draft:** the Tower page already asks for notification
  permission on loading and shows every Tower event from every open tab (Spec 0081). The spec replaces
  both: asked on a press only, and only what the Machine Manager sends.
- **Only the Tower page shows them.** A workspace dashboard closes its event stream while hidden, so a
  background dashboard tab would never hear of one.
- **Once per browser, decided by Tower.** Each browser gets its own, since Tower cannot know which
  computer the person is at.
- **`afx machine attention` prints no requests**, so the Machine Manager cannot see them today. The spec
  fixes it.
- **#2294** has agreed the four things needed for Stuck items: a read that needs no page, ids
  `stuck.<kind>.<agent>`, the cause and since when. The same agent stuck again has the same id, so the
  start time is compared too.
- **The review ran twice.** The channel decision arrived while the first round was reading the old draft.
  Codex had finished; its points on the parts that stayed were taken in. Claude's run was stopped. Both
  then reviewed the rewritten text, and both asked for changes; nearly all were taken.
- **Items are named by a code Tower makes**, not by `<workspace>:<id>` as first written. Nothing limits what
  an id in a decisions file may hold, a Windows path holds a colon, and a workspace's name can change.
- **`POST /api/notify` already exists** (it broadcasts an event to open pages), so the new routes are
  `/api/notifications`.
- **A behaviour that shipped stops**: Spec 0081's browser notification for every Tower event. The spec lists
  what is lost and what stays. Its gate, blocked and build-failed notices are never sent: nothing calls them.
- **Wrong in an earlier version, corrected:** "no phone browser shows a notification from a tab". Firefox on
  Android is listed as able to. A phone stops a page it is not showing, so the conclusion stands.
- **Tracked requests added at the gate, on the architect's word.** #2299 adds Track on a request. Tracked and
  no longer tracked are told, and every line about a tracked request says so. The spec works without #2299.
- **Tracked needs no rule.** I first wrote that a tracked request notifies only when a rule covers it. The
  architect reads the owner's words otherwise: pressing Track is the word. The message and the role text say
  so, judgment still applies, and it stops at Done.
- **Spec approved by the owner, 14 December**, as it stands and with Tower's own notification when the
  Machine Manager is not listening. That word covers the spec gate only.

## Plan

- **Eight phases.** Noticing, telling, the record and limit, `afx notify`, showing, opening, the role with the
  documents and the whole path, then Stuck items and tracked requests. Only the last one waits on #2294 and #2299, so the rest
  can be finished first.
- **The comparison uses Tower's in-memory list of running workspaces**, not the one the page's reads use: that
  one can reconnect a session, which a timer must not do with no page open.
- **Checked before relying on it:** Playwright's headless shell reports notification permission as denied even
  when a test grants it. Full Chromium shows a real one and sends its `show` event, so the new browser suite
  has its own configuration.
- **Trial Towers in existing suites turn the messages off**, since those suites count what their stand-in
  Machine Manager receives. The new suites turn them on.
- **Small additions to the spec's tables**, each with its reason in the plan: an item's title beside what was
  last compared (a closed item is gone when its line is written), and an end for Tower's own "not listening"
  notification, so it is not shown after it has stopped being true.
- **The review found a real fault.** With the Machine Manager turned off while a message was held, the old
  message would have been delivered as soon as it started. It is now withdrawn, and its changes are told later.
- **Files with a time-only stamp** are parsed on every read today, which would have broken the spec's cost rule.
  The comparison may reuse their parse, since it uses no times from the file.

## Building

- **Phase 1, Tower notices every change (`changes_noticed`).** A timer compares each running workspace's list
  every 5 seconds and writes what differs to Tower's database. Nothing reads those rows yet.
- **One thing the plan missed.** The memo of a workspace's configured decisions path runs out after 5 seconds and
  then read the config files again, so every comparison would have read them. The memo is now kept while
  every config file has the same date and size. A config error is still looked into each time, since its cause
  can be outside those files. `servers/decisions/file.ts` was not in the plan's list.
- **Two columns beyond the spec's tables**, besides the plan's: `attention_changes.item_kind`, since a closed item's
  line names its kind and the item is gone; and the browser's name on `notification_shows`, since a
  browser that is not on has no row of its own to take it from.
- **The first comparison waits for the file to settle**, so its one line counts everything. One whose file cannot
  be read says so, and counts the items when it can be read.
- **Cost with nothing changed**: 0.3% of one processor core for 20 workspaces of 30 items and 5 requests each.
  The spec allows 1%, Stuck items included. To be measured again when those are in.
- The migration is v33 for now. #2299 plans that number too; the second to merge takes the next.
- **Phase 2, the Machine Manager is told (`manager_told`).** The changes go out as one inbox message from
  `af-attention`, which replaces the one still waiting. It quotes the person's rules as they are when it is written.
- **"Newer than the waiting message" is judged by a change's id, not by the clock.** A test showed the clock does
  not do: a change in the same millisecond, or after the clock was set back, would not have refreshed it.
  After a Tower restart a waiting message is rewritten once, since how far it went is not recorded.
- **No notice about held mail is raised for these messages**, by leaving them out of the queries such notices are
  judged by, as #2299 does for the Attention tab's. A skip further on, as the plan had it, would still have let one
  that had waited long make another agent be told at once that its own new message was stuck.
- **A line about a whole workspace has no code**, so the message then says to leave out `--item`.
- **`afx machine attention` on this Tower makes a second read** for requests and codes. If that fails the command
  fails: a list without its requests would look complete.
- **Phase 3, notifications are kept (`notifications_kept`).** Tower records a notification, holds it to the limit, and gives
  it to one tab of each browser. `afx notify` and the page that shows them come in the next phases.
- **One the browser fails to show** waits after that only for the page's own message, so it is not offered to the same
  browser again and again. The reason it failed is kept once the page has shown it.
- **A report never takes back a later one**: a browser sends "closed" after a press, and the press is what counts.
- **An item judged closed is judged again at the next read**, and nothing is written. A file caught half-written
  delays its notification, and loses none.
- **A code that no open item has** is refused, and the refusal names any workspace whose file cannot be read, since
  the item may be there.
- **The refusal at the limit says in how long the next may be sent**, not at what time, since the reader may be in
  another time zone. The answer also carries the time itself, for a program.
- **The clock set back** does not stop notifications for as long as it was ahead.
- **Phase 4, `afx notify` and Tower's own notification (`notify_command`).** The command sends the words as given
  and prints Tower's answer or refusal as it came. With `--json` a refusal also carries Tower's code and the time.
- **Asked and not answered is not "not sent".** When Tower took the request and did not answer, the command says the
  notification may have been sent, and that `afx notify --status` lists it if it was.
- **Words without quotes are refused**, or only the first would have been sent.
- **"The Machine Manager is not listening" needs two minutes of Tower looking without a break**, besides the spec's 15
  minutes. After a restart, a sleep or a time switched off, an old change is about to be told, and the notice would have
  been false. Where nobody listens then either, it comes up to two minutes late.
- **Dismissing the waiting message does not end that notice**, only a delivery does: a dismissal does not show that
  anybody listens.
- The wording for a Tower that is older or does not answer was the same in `afx machine` and `afx manager`. It is now
  one function, and `afx notify` uses it.
- **Phase 4's first run of the checks failed on one test, whose clock was wrong**: `bugfix-2193-clean-stop.test.ts` ("waits, when
  it stops, for the close of a connection a reconnect let go a moment before"). It failed alone too, one run in three. The
  builder of #2299 had found the cause and fixed the test, and #2294 carries the same lines. They are taken here as well
  (`e74a06f90`), so that all three branches agree. No limit is longer, and nothing is skipped.
- **The second run failed on one other test, on its 5-second limit** (`record-reader.test.ts`, "reads the same entries both ways,
  wherever lines and chunks end"). Alone it takes under 2 seconds and passes. The machine was busy, so the architect's commit for
  that from PR #2297 is taken (`6f92958d2`): `CODEV_TEST_LOADED_MACHINE=1` gives one run the longer limits Windows already has.
  The default is unchanged, and CI does not set it.
- **`main` merged in before Phase 5** (#2306 and others). The machine config's new parts and this branch's `configFilesStamp`
  both stay. What waits on the person is now counted by #2306's `openRequestCounts`, so a request whose message was
  dismissed counts. A dismissal is told to the Machine Manager as no change: it is the person's own press, and the spec's
  table does not name it.
- **Phase 5, the page (`page_shows`).** Only Tower knows whether a browser is on. The page keeps a random id and asks under it
  whenever the browser allows notifications, so a permission given long ago turns nothing on, and one tab's press is
  known to the others without a message between them.
- **One ask at a time, and a press waits its turn**, so an answer on its way when "Turn off" is pressed cannot turn the
  line on again. An ask that failed is made again after 30 seconds, besides the moments the spec names.
- **A report that could not be sent goes before the next ask**, or Tower would offer again what was already shown.
- **The line follows the Machine Manager without a look away**: the page already reads its state every 5 seconds, and asks
  Tower again when it changes.
- **A browser that keeps nothing is not turned on**, and the line says why: each of its tabs would be a browser of its own.
- **Two Towers behind Codev Cloud share one origin**, and so its notifications. Each tag names its Tower's address, so one
  Tower's notification never takes the place of another's.
- **The browser suite needs full Chromium.** The headless shell the other suites run in reports every notification
  permission as denied, also when it is granted. Full Chromium shows a real one and says so, so the suite has a config of
  its own (`playwright.notifications.config.ts`) and a Tower of its own.
- **`afx notify`'s limit counts a suite's notifications too**, so each test clears them in the trial Tower's database.
- **Phase 6, a press opens the item, and what waited shows in the page (`press_opens`).** A press asks for a read of its
  own, and nothing is decided before that read answers, so an older answer never says that a new item is closed.
- **"No longer open" and "not running" are judged again at each read**, so the line goes when it stops being true. An item
  that comes back then does not pull the person to it. A file that could not be read is never called closed.
- **The focus is taken only if the person has not moved it** since the press.
- **Pressed in a tab that shows only the Machine Manager's pane** (`?pane=manager`), the page's tabs come in beside it and
  `pane` leaves the address. The plan kept `?pane=`, but that tab then had nowhere to show the item. `?pane=tabs` stays.
- **The page's host is one `open(target)`**, not the plan's `openItem(workspace, item)`: a press also leads to the
  Attention tab (several shown as one) or only to the page.
- **With notifications off and a page in view, a notification shows in the page at once**, so `afx notify` then says "in
  the page only".
- **A later notification about the same item takes the earlier one's line** in the page's message, and both are reported.
- **A browser that keeps nothing gets a new id at each load**, so it sees again what it only closed. Nothing can be done
  about that without storage.
- **Phase 7, the role, the documents and the whole path (`role_docs_proof`).** The Machine Manager's role has a section on
  notifying the person: the rules file, writing a rule in the person's words and reading the list back, weighing each change,
  one notification for several matches, writing for someone glancing up, what it cannot keep, where a notification reaches,
  and that a waiting one is recorded. Tracked requests are left to Phase 8, with #2299's section.
- **The role gives no rate numbers.** The spec asks for rate limits as judgment in the role, beside Tower's hard floor. The
  role says each notification interrupts the person and names the floor, and `afx notify --status` says how many more may go.
  The numbers are in the skill and the command reference, which describe the command.
- **The role's landing page said "Decisions"** for the tab the page calls Attention. Corrected in passing.
- **The browser suite's Machine Manager is now a stand-in named `claude`, at a ready prompt**, so the inbox's gate delivers
  it the messages of changes as it would a real one. The headline test needs that: the message must really reach it, and it
  runs the built `afx notify` with the code taken from that message. The other tests in the suite are unchanged.
- **The headline test first waited in vain, twice, for causes in the test.** A request sent before Tower had looked at the
  workspace once is counted in that first look ("looked at for the first time: 1 open"), not told as sent and answered; the
  test now waits for that first look before it sends. Then the "no page open" step found the first browser still open, so
  `afx notify` said shown, not waiting; the test now closes it first. A failure of the step now prints the Machine Manager's
  terminal, every message of changes with its state and the gate's reason, and the changes untold.
- **The whole path passes**: a rule in `notification-rules.md`, a request sent and answered, the message delivered to the
  stand-in, which runs the built `afx notify --item <code from the message>`; Chromium shows it from a tab behind others, the
  press opens the request; with no page open it waits, and at phone width, in a browser that cannot notify, it shows in the
  page and the press opens the request. The whole notifications suite passes (24), and the trial-Tower e2e files (53).
- **Cost.** A harness (`packages/codev/scripts/spec-2296-cost-harness.mts`) starts a scratch Tower with 20 workspaces and
  40 terminals, half the items' files with a time-only stamp, nothing changing and no page open, and measures Tower's CPU
  with `attentionChanges` on and off. Tower takes ten activations a minute from one address, so it waits out the minute.
- **Cost measured**: with nothing changing and no page open, the comparison costs 0.36% of one core (Tower at 1.09% with
  `attentionChanges` on, 0.73% off, over ten minutes each), under the 1% target, and the time-only stamps found no change.
- **Windows found two faults in my tests (CI on the Phase 7 head).** The Dashboard E2E run passed; the Windows unit suite failed
  7 tests, all in two of my files, none in the product code.
  - *A code that two open items share*: the test searched for two ids with one code over the path as written, `/w/shop`, while
    Tower hashes the path as the platform spells it. On Windows the two are not the same, so the pair did not collide for Tower.
    The search now uses the same canonical path.
  - *`afx notify` against a test Tower*: six tests' first request was reset (ECONNRESET), each one that needed a new connection.
    The file kept one Tower for all its tests and reached it at `localhost`, from the process that also serves it; on Windows that
    tries `::1` and then `127.0.0.1`, each with a quarter of a second, on the event loop that must accept it. Now each test has a
    Tower of its own at `127.0.0.1`, as `machine-commands.test.ts` does, which passes on Windows. Re-run on Windows to show it.
- **The Windows re-run showed the two fixes hold** (the colliding code, and no reset in any test), and found one more fault of
  the same kind: `afx notify --item` in two tests was given a code worked out when the file was loaded, from `/w/shop`. On Windows
  a path with no drive takes the drive of the folder it is read in, and the test then moves to its own folder on another drive,
  so Tower's code for the item was another. The code is now worked out in the test. Tower itself reads only full paths.

## Phase 8: Track a request merged first (15 Dec)

- **Track (#2299) merged before Stuck (#2294)**, so main's instruction was to build the tracked half now and leave the Stuck
  half until #2294 merges. Merging main moved this project's migration to v34 (Track took v33), joined the two exclusions
  from the held-mail notices into one, and put "Notifying the person" after "Ask the person first" in the role, because
  #2299's test fixes both neighbours of its own section. The skill hashes were regenerated after the merge commit; run
  during an uncommitted merge, the generator cannot see main's history and drops main's hashes.
- **What #2299 gives**: a tracked request has a `trackedAt` (its latest Track), and is set aside in the Tracking list until
  an answer comes after that. Only Done ends tracking, so "no longer tracked" happens only at Done, which is told as
  "ended, no longer tracked". A second Track records only once a new answer has come, so a newer `trackedAt` is a new press.
- **Built**: the comparison reads the Tracking list too, so a set-aside request is still compared, named by its code and
  opened from a notification. One set aside waits on nobody, as the page counts it. The request's state keeps `tracked` (ms).
  A newer one is told as "the person tracked it", ordered against an answer from the same five seconds: set aside means
  Track came after every answer. Every line about a request tracked now says `tracked`; the message names those lines
  ("Line 2 is tracked: ... That needs no rule; use judgment."), and with no rule it says only the tracked requests can call
  for a notification and gives the command. With no rule, a change to a tracked request untold for 15 minutes also brings
  Tower's not-listening notification. `afx machine attention` lists tracked requests, marked, a set-aside one as "set aside
  until it is answered again" and not counted. On the page, a press for a tracked request opens the Tracking group and its
  row, also when the person had shut the group and folded the row.
- **After an upgrade**, a request tracked before this code ran is told once as tracked: its kept state has no `tracked`.
  That is true, and the role tells the Machine Manager not to notify the person of what they did themselves.

## Phase 8: Stuck items, after #2294 merged (15 Dec)

- **Merging main brought Stuck (#2294)**: seven files conflicted, as main expected (the Attention panel, the Machine view, its
  test, the pane's API, both command references and `arch.md`). One fix came with it: a press for an item with no row now
  also closes an open Stuck session, so the line that says why is seen.
- **Built**: every third tick (15 s) the comparison reads each running workspace's Stuck items through #2294's one judgment,
  over the terminals Tower holds in memory (`stuckHeldInMemory` in `tower-routes.ts`; never the rehydrating read, which can
  reconnect a session). Each is kept by its cause and start and told by itself, also in a workspace not yet compared:
  `appeared` with #2294's `why`, `cause` for another cause at the same start or an earlier one, `cleared`. A newer start is
  told as appeared again, as the plan says. The Machine Manager's own is never one. A Stuck read that fails is logged and the
  tick goes on telling. The message line is `[code] shop · stuck since 14:02 · builder spir-44 · appeared: <why>`, in this
  computer's time, with the day when it is another day. `afx notify --item` finds a Stuck item by its code (title
  `shop · builder spir-44 is stuck`, text its `why`), and its notification stops waiting once it has cleared, judged only
  while its workspace runs. `afx machine attention` prints Stuck items with codes. On the page, a press rings the Stuck
  card; one cleared meanwhile says "builder spir-44 in shop is no longer stuck." Role, both command references, the
  skill and `arch.md` say so.
- **A cost to know of**: #2294 reads a workspace's builder files from disk only while one of its builders already has a
  cause, as the page's read does. So with nothing stuck a comparison reads no file; while a builder stays stuck, each 15 s
  read lists that workspace's builders. That is #2294's one judgment; the plan says to add no second detector.
- **Checked so far**: every touched unit test file passes (codev: the 2296 files, the Stuck files, machine reads and
  routes, 578 tests after two notification tests were given the new Stuck source; web: openItem). Typecheck clean in both.
- **Not yet run**: the new browser test in `spec-2296-notifications.test.ts` (a stuck terminal drawn by #2294's stand-in at
  the account dialog, its notification pressed, then cleared before a second press). Written, not run: the Mac restarts
  tonight and a scratch Tower must not be left up.
- **Next step, cold**: `npm run build` in `packages/codev`, then in the background through the slot wrapper:
  `TOWER_TEST_PORT=<free port> npx playwright test --config playwright.notifications.config.ts` (the whole file, 26 tests);
  fix what fails. Then the trial-Tower check that a Stuck item reaches the Machine Manager's inbox within 40 s, the cost
  measured again with Stuck reads, renumber the migration to v35 at the next take of main (the kept log takes v34), ask
  main for a whole-suite slot, and `porch done 2296`.

## Phase 8: main taken again, migration v35 (15 Dec, after the restart)

- **The kept log (#2303) merged first and took v34**, so this project's tables are now added by migration v35. Main's
  v34 test says v35 follows it; this project's test walks a v34 database, with the log's tables and a row, to v35.
- **Conflicts**: nineteen files: the migration runner and schema (both steps kept, the log's first); the respelling
  and removal of a workspace's rows (both kinds); the parse cache, where the kept log is told of every cached answer:
  a comparison's reuse of a file with a time-only stamp tells it too, with the same version and text it was told when
  that text was parsed; the SDK's type import; the browser suites' ignore list; and the migration tests, each now
  naming v34 and v35. Four tests that git merged silently still said the current version was 34; fixed.
- **The comparison now feeds the kept log**: it reads through the same cache every 5 s, and the log's recorder writes
  only when a file's version changes, so a comparison with nothing changed still writes nothing.
- **Not yet verified**: the machine is over main's load line, so no build, typecheck or test has run on this merge.
  Next, once the 5-minute load is under 30: rebuild types and SDK, typecheck both packages, run the migration tests
  and the touched files one at a time, regenerate the skill hashes (after this commit) and commit them; then the
  notifications browser suite, as the entry above says.
- **Verified after the take, in main's slot** (15 Dec): the build and both typechecks; the migration tests; v35 run on a
  copy of a v34 database (its five tables added empty, no other table's rows changed, a second run did nothing); the
  whole unit suite, every file passing; and the notifications browser suite, 26 of 26. The new Stuck test failed at
  first: that suite's Tower runs every architect started on the default as its own stub, main among them, so the
  stand-in never ran. It is now a second architect, started on a profile, which the stub never replaces. Seen in the
  screenshot: the press opens Attention with the Stuck card first, ringed, and the tab counts it as stuck.
- **Next**: the cost harness with the Stuck reads, a trial-Tower check of a Stuck item reaching the Machine Manager's
  inbox, then `porch done`.
- **A Stuck item in the Machine Manager's inbox, shown** (15 Dec): the Stuck browser test now also waits for the message
  that names the terminal, `[code] desk · stuck since HH:MM · architect clerk · appeared: …`, and checks its code is
  the one a notification about it is posted by. Run alone, the item was in the inbox 11.7 s after the stand-in drew
  the account dialog (the plan's bound is 40 s). In the whole suite it took 61.5 s, because a message had been
  delivered in the minute before, and the next waits for that minute to end, as the spec says. The test checks the
  40 s bound only when no message spaces it. The whole notifications suite passes, 26 of 26.
- **Cost, with the Stuck reads**: 0.42% of one core with nothing changing (Tower at 1.56% with `attentionChanges` on,
  1.14% off, ten minutes each; it was 0.36% before the Stuck reads). Under the 1% bound. None of the harness's
  terminals is stuck, so this is the common case: a builder that stays stuck adds the listing of its files every 15 s.
- **Next**: `porch done 2296` (its checks run the build and the whole unit suite, after main's go), then review.

## Review (15 Dec)

- **The review and the PR** (#2372). Three PR consultation rounds, codex and claude. Codex asked each time for
  the Dashboard E2E and Windows runs on the gate head, which by the architect's order came after the rounds. The
  rest, fixed: the heading counts changes, not items; a tracked time that is not one fails the comparison; every
  kind of change timed on its own on a trial Tower; a message that cannot be written no longer silences the
  not-listening notification; the skill asks for dated rules again; the one-line message checked against the
  inbox's limit. One point was rebutted from the spec: a line's workspace is never cut.
- **Windows** found what no POSIX run could: the role, grown to 17.5 KB, no longer fitted the shellper's command
  line (`spawn ENAMETOOLONG`). On the architect's word the role keeps the judgment and the `afx` skill the how
  (15.4 KB), with a guard test until #1697 takes the config off the command line. The same run found a fault in
  Spec 2338's History test (the mocked and the real path spelling); fixed in its own commit.
- **The Stuck browser test** failed twice over on its first CI run: its bound skipped a delivery after the dialog
  that spaced the message, and its retries took an earlier attempt's message. Both fixed; run twice on one Tower.
- **Main merged twice**, each time on the architect's word; the second time only the generated skill hashes
  conflicted, regenerated by the generator after the merge commit.
- **CI on the gate head**: Windows with the full suites, Dashboard E2E with the notifications suite 26 of 26 in
  full Chromium, and the 11 PR checks, all first run.
- **The owner approved the `pr` gate** on 15 Dec, through the Attention page, relayed by the architect.

## Verify (15 Dec)

- **The PR's head, built and running**: a build of the head after the approval (its stamp names that commit, with
  nothing uncommitted; only porch's records differ from the approved head). On a trial Tower of its own, with a
  stand-in Machine Manager: `spec-2296-manager-told.e2e.test.ts`, 9 of 9. Every kind of change reached the held
  message within 30 s; stopped, one message named everything with the rule quoted; turned off, it was withdrawn;
  started, one message was delivered onto its prompt; and it notified the person with `afx notify` by the code in
  that message. The role and the `afx` skill written into its directory still lead it to notify.
- **The whole path in a browser**, on another trial Tower with full Chromium: a rule written, a request answered,
  the stand-in Machine Manager ran the built `afx notify --item <code>`, Chromium showed the notification from a
  tab behind others, and the press opened the request. 1 of 1.
- **Not shown**, as the PR says: a real Claude Code as the Machine Manager, and a person seeing a real desktop
  notification.
