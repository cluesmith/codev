# aspir-2225: a shell on the machine, from Tower's machine page

## 2026-12-11: specify

- The issue's design assumes a shell's record with no workspace fits the table. It does not: the
  table's CHECK allows that only for the Machine Manager. Told the architect, who agreed to a step
  that relaxes the CHECK and changes nothing else. Number 30, or 31 if the Attention tab's step
  reaches main first; settled at the merge.
- The danger in this work is not the new code but the readers of the records. The Machine Manager's
  reconnect takes every record with no workspace as its own and ends all but the first, so a machine
  shell would be ended at the next Tower start.
- Found on the way: a workspace shell is not given `CODEV_TOWER_PORT`, so `afx` in one on a Tower off
  the default port talks to the default one. In the spec as an adjacent fix.
- Spec written: shells live in the left pane beside the Machine Manager, in a strip with New shell.
- The architect read the spec and changed two things: an ended shell goes from the list and its
  record is deleted (no Remove, no "ended" entry); and the control is "+ Shell", as in a workspace's
  dashboard, not "New shell". Both in the spec. So the risk moves: deleting a record on a lost
  connection, or on Tower stopping, would lose a running shell. The spec says neither is an end.

## Plan written (2026-12-11)

Four phases: the records (database step and every reader), Tower (the module and routes), the page (the
strip), the proof (browser, documents, CI). The records come first because they are the part that can
lose someone's work.

Two decisions the spec left open:

- A machine shell has one id for its terminal, its session process and its row.
- Tower deletes a shell's row only on the session manager's `session-exit`, a process provably gone, or
  a refused identity. The terminal's own `exit` event also fires when Tower only lost the connection,
  so it is not used.

Two readers would do harm today and change in phase 1: the startup reconcile and the Machine Manager's
own lookup both take every row with no workspace as the Machine Manager's. Start would have adopted a
shell as the Machine Manager.

Holding for the architect's word before the plan's review round.

## The architect's word on the plan: go on (2026-12-11)

Changes: "+ Shell" has no `aria-label`; with no machine shell there is no strip, only "+ Shell" in the
Machine Manager's line, and the phone's button keeps its name; `signalRecordedProcess` (PR #2222) is
the only way a shell's process may be signalled; main is merged with that PR before
`tower-terminals.ts` is touched and before phase 1 is marked done.

One case that left open: the last shell ends by itself while chosen. With no strip there is nothing to
choose, so the Machine Manager is shown at once, with "Shell 1 has ended." until the person clicks or
types in the pane.

## Plan reviewed; phase 1 begun (2026-12-11)

Plan review: Codex and Claude both COMMENT; answers in
`codev/projects/2225-machine-page-open-a-shell-on-t/2225-plan-iter1-rebuttals.md`. The architect answered
my two questions: Close on a connected shell goes through `stopTerminal` (the whole tree);
`signalRecordedProcess` only where Tower holds no connection, and the code says so in one sentence where
Close chooses. The last shell ending by itself goes back to the Machine Manager with the ended line.

Phase 1 so far, uncommitted: step 30 (schema CHECK, `rebuildTable`), `isMachineManagerSession` /
`isMachineShellSession`, `persistedMachineManagerRows` by type, the step-number tests moved to 30, and
`spec-2225-migration-v30.test.ts`. The ten migration test files pass (163 tests). Waiting on PR #2222
before touching `tower-terminals.ts`.

## Phase 1 finished (2026-12-11)

- PR #2222 (the signalling fix) merged into main at 15:52 UTC; main merged here before
  `tower-terminals.ts` was touched. The two test files held back until then run again (the
  architect lifted the exclusion), and since #2222 a unit test that signals a process it did not
  start fails by design.
- Readers table re-checked against the merged code: #2222 changed only how the reconcile signals
  a swept workspace row (`signalRecordedProcess`) and no reader's choice of rows. One reader the
  table missed, `afx workspace recover`, goes through `getTerminalSessionsForWorkspace`, so it is
  workspace only.
- The reconcile now hands the Machine Manager only its own rows (`isMachineManagerSession`) and
  keeps and logs a machine shell's until phase 2's module takes it. Its hook is renamed
  `adoptMachineManagerSessions`, since it no longer gets every machine-scope row.
- Tests: every reader `spec-2041-machine-scope-readers` covers now runs with a machine shell's
  row too (husk sweep, per-workspace readers, the worktree prune, the machine-status memory
  figure, workspace removal, `afx manager attach` with Tower down, canonicalization, whoami,
  builder lookup, the reconcile). A Start with two machine shells' rows present (one dead, one
  alive) leaves both untouched; against the old query that test fails, the rows deleted.
  `workspaceShellpers` (machine-status) and `recordedMachineManagerSession` (manager) are
  exported for those tests.
- Database step is still 30: the Attention tab's step has not reached main.
- The #2199 test's Machine Manager row said `type: 'shell'`, which only the old CHECK made
  harmless; it says `'machine-manager'` now.

## Phase 2: machine shells in Tower (2026-12-11)

Two commits, one plan phase (the deviation the state file recorded): the module, types and wiring;
then the routes, with the adjacent `CODEV_TOWER_PORT` fix for workspace shells.

- `servers/machine-shells.ts` holds every machine shell's terminal, session process and record under
  one id, and runs open, close, rename and each reconnect one at a time.
- A record goes only on the program's exit (the session manager's `session-exit`), a session process
  provably gone or refusing its identity at reconnect, or a Close. A lost connection makes the shell
  `unreachable` with the reason, retried at most every 30 seconds when listed; Tower stopping deletes
  nothing.
- Close on a connected shell goes through `stopTerminal` (whole tree); a shell Tower cannot connect
  to is refused as UNREACHABLE, and Close signals no recorded pid. The one sentence saying so is
  where Close chooses.
- `DELETE /api/terminals/<id>` on a machine shell goes to the same Close, so no route drops the record
  of a shell still running; `PATCH .../rename` renames among machine shells, keeping the number.
- The terminal list and the list Codev Cloud is sent leave machine shells out; no read another Tower
  makes names them (`PEER_READ_NAMES` unchanged).
- Adjacent fix: a workspace shell was never told its Tower's port, so `afx` inside one on a Tower not
  on 4100 reached the wrong Tower. Both ways it starts now set `CODEV_TOWER_PORT`.
- Phase 1's reconcile test asserted the "Keeping N machine shell rows" log that this phase replaces;
  it now asserts the hand-off to the machine shells, and that either owner's reconcile throwing
  leaves the other its rows.
- Tests for the three readers the plan marked "None; test" that need a machine shell in memory: the
  session log sweep keeps an open shell's log (its id is among the terminals Tower holds); a machine
  shell on claude's sign-in screen (claude run by hand in it) has no screen profile and is never
  restarted; owner time counts a machine shell's input for no workspace.
- End-to-end, on a scratch Tower with `/bin/sh` (9 tests): open, `pwd` is the home, the environment
  printed by the shell; a second; nothing workspace-shaped, and the sources of another Tower's three
  reads hold neither ids nor names; a Tower restart keeps both (same ids, processes, screens) and the
  Machine Manager; restarting the Machine Manager leaves them; exit while running, exit while Tower is
  stopped and a killed session process all leave no record; `afx rename` (the built CLI) inside one
  reaches this Tower; Close ends a background child too, and a second Close is NOT_FOUND; no key, a
  wrong key and a bad Host answer exactly as the workspace shell route does, and the tunnel's marker
  with the key is accepted.
- Deviation: the e2e does not reach the terminal limit. Tower's limit is fixed at 100 with no
  override, so reaching it would start 100 shells on the machine. The limit's refusal is covered by
  the module test (a real terminal manager at a small limit) and the route test (503, the sentence).
- The e2e's first two runs failed on the test itself: `/bin/sh` here is bash, whose history expansion
  read `!"` in the typed line as a history event. The line now ends with `$!`.
- An exited shell's session process stays until the next start's orphan sweep, as every exited
  shell's does (the session manager unlinks its socket; #905, #1198). Not changed here.

## Phase 3: the strip in the left pane (2026-12-11)

Two commits: the pane, then test updates outside `apps/web`.

- `MachinePane` is now what `mount` renders: the region, then the strip (with a machine shell), the
  pane's own lines, and the chosen entry's line and terminal. `MachineManagerPane` is the Machine
  Manager's line and terminal inside it; it takes + Shell (in its line, after the title, with no
  shell) and the pane's notes. Its terminal sits at the same place in the tree whether the strip is
  there or not, so the strip coming or going does not reconnect it (a test holds the DOM node).
- `paneChoice.ts` decides the chosen entry as the list changes, pure. `machineShellsStore.ts` reads
  the list (start, every 5 s while visible, on becoming visible, after an action, when a terminal's
  session is gone), one read at a time, drops an answer that predates a change made here, keeps the
  last list on a failure, and reads `STARTING_UP` again after a second without a word.
- A close here could be taken for an end: the store's removal and the pane's new choice are separate
  React updates, and the store's is the more urgent one. The pane now records the shell closed here
  (a ref, set just before the list drops it) and the pure choice function chooses the entry to its
  left when that shell goes. No ordering of renders shows "has ended" for a close.
- Close's question uses React Aria buttons, as Stop's does: Safari does not focus a clicked button,
  so pressing Close would have looked like the focus leaving and cancelled the question on a phone.
- Added `autoFocus` to the shared Terminal (one line after `term.open`, default off, its own test):
  + Shell puts the cursor in the new shell. Not in the plan's file list.
- + Shell in the Machine Manager's line reaches 4px into the line's padding (`margin-block: -4px`),
  so the line is no taller, and the state's flex basis drops from 16em to 10em so it stays beside the
  title at 390 px. To be measured in the browser in phase 4.
- The page's phone switch reads "Manager and shells" while there is a machine shell, from a callback
  `mount` now takes.
- Existing browser suites (`spec-2041-pane`, `spec-2041-two-pane`, `spec-2045-machine-view`) counted
  every button in the Machine Manager's line as its controls; + Shell is now there. They now read
  `.codev-mm-pane__controls`, which is what they assert (Start only while not running). Run in phase 4.
- Pane sizes, before → after: script 1,115.83 kB (332.91 kB gzip) → 1,126.57 kB (335.99 kB);
  styles 65.21 kB (11.31 kB) → 67.08 kB (11.55 kB).
- Local test note: this Mac's Node 26 defines its own `localStorage`, which shadows jsdom's, so 163
  existing `apps/web` tests fail here on `getItem` of undefined. With `--no-experimental-webstorage`
  all 1648 pass. CI runs Node 22. Not a flaky test and not this change.

## Phase 4: the browser proof (2026-12-11)

- New browser suite `e2e/spec-2225-machine-shells.test.ts`, in the Machine Manager config. It runs on
  a Tower of its own on TOWER_TEST_PORT + 4 (`e2e/machine-shells-tower.ts`), which it starts, stops
  as `afx tower stop` does and starts again; the run's teardown stops it and ends its session
  processes if the suite did not. Its Machine Manager is the stub run as `claude`, drawing claude's
  ready prompt, so the state reads "Running (claude)." as it most often does; its shells run
  `/bin/sh` with a startup file (`ENV`) that sets a plain prompt and, while a marker file exists,
  exits at once (the "broken startup file" case).
- The issue's done-when, three times: 390 × 844, 1280 × 800, and 390 × 844 through the
  `/t/<tower>/` prefix stand-in (every request and socket under the prefix, none refused, no CSP
  violation). Each run: no shell (no strip, + Shell the pane's only button, its title, no
  `aria-label`, the page's parts the same with and without it); + Shell (chosen, cursor in it,
  strip and "Manager and shells" come; on a phone the on-screen keys); `pwd` prints the home; a
  second shell; reload (both listed, the chosen one remembered, each screen replayed); the strip's
  keys; Tower stopped (the page keeps its list and says it could not read it) and started (the
  page recovers by itself, same ids, the shell takes typing, screens after a reload); Close (asks,
  Cancel, Escape and focus leaving keep it; Close ends the shell, a background `sleep` and its
  session process, checked by pid; the entry to its left chosen); `exit` (gone, "Shell 2 has
  ended."); the last one closed (strip and the phone's name go); one that exits at once (the
  Machine Manager at once, "Shell 1 has ended." until a click). Once each: five shells at 360 px
  (no sideways scroll, + Shell fully in view, the strip scrolls in itself, a long name cut with an
  ellipsis); two pages on one Tower (listed on the other at its next read, one closes what the
  other shows, which says it ended; reloaded, the Machine Manager); the off Tower's Machine Manager
  not running (a shell opens, connects, closes; its strip entry says the state).
- Found by the browser: with a long Machine Manager state (the first run's stub read "readiness not
  known", seven lines) at desktop width the state sits beside the title and + Shell takes about
  75 px of its width, so the line grew 32 px. At phone width a long state is on its own row either
  way. No plain CSS keeps + Shell in the line and the line never taller. Asked the architect, who
  accepted my recommendation: the spec now says "no taller while the state fits beside it; a long
  state may wrap a line or two more at desktop width", no placement by script. The suite asserts
  equality for the short state at both widths, and for "Not ready" at desktop that only the
  state's own wrapping changes (the line grows by what the state grows, the terminal moves and
  shrinks by as much, the title re-centres, nothing else moves), with a screenshot for the owner.
- The existing Machine Manager browser suites, whose button counting phase 3 changed, pass in a
  browser: the whole config, 88 passed, 2 skipped (spec-2045's opt-in screenshot tests).
- Windows workflow on the phase 3 head (run 48838557168): the Windows test passes on native
  Windows (opens in the home in PowerShell, survives `afx tower stop`/`start`, Close ends it). One
  phase 2 unit test expected `/bin/sh` from `$SHELL` everywhere; on Windows a machine shell runs
  the machine config's shell, PowerShell by default. Fixed in this phase. Its "Install
  verification" job failed on an npm registry 404 for `bare-fs@4.10.0`, nothing of this change.
- Found by the browser, fixed in the pane: after a reload with a shell remembered, the choice is
  `remembered` until the first list, and the pane showed the Machine Manager meanwhile, terminal and
  all, dropping it as soon as the list came. A socket for nothing, against the spec's "only the
  chosen terminal is connected", and at desktop width about one run in three xterm 5.5 then threw
  "Cannot read properties of undefined (reading 'dimensions')": a new terminal's Viewport schedules
  `syncScrollArea` (a 0 ms timer, a frame) that its dispose does not cancel. Now the Machine
  Manager's line stands in with no terminal until the list says whether the shell is there (a failed
  first read shows its terminal at once). Unit tests for the three cases; the browser suite checks a
  reload opens only the chosen terminal's socket and the page throws nothing.
- Found in my own helper: `startShellsTower` took the log's size in bytes and sliced the text in
  characters. Tower's log lines carry `→` and `—`, so each restart in a run moved the offset further
  past the new output, until it skipped the "listening" line and every later start timed out. It
  slices bytes now. A failed test keeps the suite Tower's log as a file in its results.
- Seen once in about forty restarts by this suite (a phone run, before those fixes), not again: after
  the suite's Tower restart, Shell 1's record was gone (Shell 2's kept). No log was kept that time (the run folder goes
  at teardown); the suite now keeps it on any failure. Reading the code, nothing deletes a machine
  shell's row at a graceful stop (the listener is off before the terminals go, and nothing else
  deletes machine-scope rows), so I cannot say what it was; recorded here and in the PR as seen once.
- arch.md: "Machine shells" paragraph in "The Machine Manager and Machine Scope", its reconcile
  hand-off by type, and the "Landing page" paragraph's left pane.
- Merged main at e1a8eef44 (PR #2228, issue 2226): one conflict, Terminal.tsx's props (main dropped
  `conversationControl`, this branch added `autoFocus`), both kept. Main touched no migration: the
  database step stays 30.
- Final local run on the merged build: the whole spec-2225 suite twice, 14 passed. Screenshots from
  it in `codev/reviews/2225-machine-page-open-a-shell-on-t/`: phone and desktop, no shells and two
  shells, and the long state at desktop width for the owner. Strays swept after the runs: none (no
  test Tower, browser or session process left; the run folders gone).
- Checks on the merged head: build passes; `npm test -- --exclude='**/e2e/**'` 16067 passed, 1 failed:
  `spec-1448-hold.test.ts` "a worktree list that fails after the change is reported, for hold and
  unhold" timed out at 5 s while the machine's load peaked; alone it passed twice (36/36). Pre-existing,
  nothing of this change: a flaky test, left running. `apps/web`: 1676 passed.

## Review phase (2026-12-11)

- Merged main at 0d7579907 (PR #2227, issue 2210: Refresh asks Tower for a redraw), as the architect
  asked. Clean: it touched `Terminal.tsx`, `arch.md` and `playwright.config.ts`, as this branch does,
  in other places. This suite does not use the Spec 2202 window helpers it moved. No migration from
  main: the database step stays 30.
- On the merged head: build green; `apps/web` 1678 passed; the whole spec-2225 browser suite, 7 passed
  (Shell 1 and 2, `pwd`, reload, Tower restart, Close, exits at both widths and through the prefix,
  five shells at 360 px, two pages, the Machine Manager off). Strays swept after it: none (no test
  Tower listening, no session process or browser from the run).
- Dispatched dashboard-e2e and the Windows workflow (machine shell test + full suites) on this head;
  linked in the PR. The runs on the previous head (96f69a837) were still going when these started.
- Review written: `codev/reviews/2225-machine-page-open-a-shell-on-t.md`. Three lessons to the cold
  `lessons-learned.md` (which event deletes a session's record; slicing a log by bytes; mounting no
  terminal while a remembered choice is unconfirmed). The hot tier changed only in phase 1.

## PR review, round 1 (2026-12-11)

PR #2232 opened. Codex and Claude both COMMENT; answers in the review's "PR Review (Round 1)".

- Claude found a real defect: at open and at reconnect, the session manager no longer holding the
  session was taken as "its program exited". It also lets a session go when it declares the
  connection dead, so a connection lost during the replay would have deleted a running shell's
  record, and the next start's sweep would then have ended it. Fixed (0c0bde4db): an open or a
  reconnect records whether `session-exit` came for its id while it waited, and only that removes
  the record; let go with no exit, it is `unreachable` and kept. The reviewer's own fix
  (`rowIsProvablyGone`) would have kept a shell that exited, since its session process outlives
  the program until the next sweep. Three new tests fail against the old module; one more covers
  an exit heard during a Close's reconnect.
- The reviewer offered this as the explanation of the one lost record seen in about forty restarts.
  The timings say otherwise for a live, reachable process (recovery sleeps 500 ms before its first
  check; the replay wait is at most 500 ms), so the review says the path is closed, not that it was
  the cause.
- Also: `MachinePane` uses `chosenShellId`; the Machine Manager config's header says "a fourth Tower".
  Not done: a handshake timeout for `ShellperClient.connect()` (terminal transport; a follow-up).
- After the fix: build; the spec-2225 and machine-scope unit files, 125 passed; the Tower e2e on a
  scratch Tower, 9 passed; `apps/web` 1678 passed; the browser suite, 7 passed. Strays: none.
- The PR's Tests workflow passed on the merged head before the fix. Dashboard-e2e and Windows
  dispatched again on the fixed head (76fa8ce19).

## Main merged twice more; the step is now 31 (2026-12-11)

- PR #2231 (issue 2229, program icons) merged in clean at 81b367be2.
- PR #2233 (Spec 2209, the Attention tab) took database step 30 (`attention_thread`). Merged at
  fc560f58e with eleven conflicts, all expected: both sides' step 30, and the step-number tests and
  docs around it. This branch's step is now 31: the step, its marker, its temporary table and its
  test (renamed `spec-2225-migration-v31.test.ts`). The eight shared step-number tests are main's
  with v31 added after v30; main's `spec-2209-migration.test.ts` now expects 31 and this step's log
  after its own. `arch.md`'s landing page paragraph keeps main's Decisions → Attention and this
  branch's machine shells; `lessons-learned.md` keeps both sides. Nothing in the merge changes what
  this branch builds.
- On fc560f58e locally: build; migration, rename-guard (`spec-2209-names`), tower-page, spec-2225
  and machine-scope tests, 395 passed; `apps/web` 1713 passed; the whole Machine Manager browser
  config, 94 passed, 4 skipped (opt-in screenshot tests). Strays: none.
- Dashboard-e2e and Windows dispatched on fc560f58e.
- CI on fc560f58e: dashboard-e2e and Windows green; Tests and CLI green on 768e3bc02.
- PR #2235 (issue 2234: the shellper queues output; a GAP frame) merged in clean at 2341eaaf9. Its
  one API addition, the client's `gap` event, is handled in `PtySession`, which a machine shell's
  terminal is. On the merge locally: build; unit 316 passed; the Tower e2e on a scratch Tower with
  real session processes, 9 passed; the spec-2225 browser suite, 7 passed. Strays: none of mine
  (two test Towers and a browser seen were another builder's live run, left alone).

## The architect's integration review (2026-12-12)

- Asked: the terminal limit must count unreachable machine shells. One drops out of the terminals
  Tower holds about 30 s after its connection is lost, while its process and record stay, so the
  limit let shells open past it. Fixed in 5f6e1370c: the check adds the recorded machine shells
  whose terminal Tower does not hold (`TerminalManager.atLimit(uncounted)`, which this branch added
  and only this check uses). The test for that state failed first ("expected a refusal"); a second
  checks that a held shell is not counted twice.
- The 30-second point: the architect read that the sentence shows only after the 15 s close grace.
  True for the list and Close (a terminal stays `running` through its grace). One path did not: the
  open whose connection is let go with no exit (added in the PR review's fix) answered `unreachable`
  with the sentence while its new terminal was in that grace. It now answers `running`, as the list
  reads it and as the spec defines the state.
- The architect ran step 31 on a copy of a real database: clean.
- Main merged again at a059cdf29 (PRs #2239, #2240), clean; no new step. On the merge locally: build;
  unit 387 passed; `apps/web` 1713; the Tower e2e 9; the spec-2225 browser suite 7. Strays: none.
- Windows on d498a0185 failed. Tests, CLI and dashboard-e2e passed.
  - (a) main's `hot-tier.test.ts` (PR #2239) split on `\n` under CRLF. The architect's one-line fix:
    `/\r?\n/`.
  - (b) My route test, `read ECONNRESET` on a test's first request, one in each test job; never before.
    - Cause, inferred and not reproduced here: a keep-alive socket reused as the server closes it for
      idleness. Windows' seconds of setup and teardown sit near the 5 s idle close; Node docs,
      `request.reusedSocket`.
    - A scaled repro on this Mac's Node 26 never fails: its agent closes early and loopback FIN is
      immediate.
    - Fix: `agent: false` in the route test's, the e2e's and the Windows test's request helpers. No retry.
- c5e317bfe: all four green, Windows without ECONNRESET (49016853813).
- Main had then moved 91 commits (Spec 2141 among them; still step 30) and the PR conflicted:
  - `Terminal.tsx`: main's `link` prop beside this branch's `autoFocus`; both kept;
  - `lessons-learned.md`: both sides' lessons kept, in main's layout.
- Merged at 95a4cfcf2. Locally on the merge, all passed:
  - build and both typechecks;
  - unit 407; `apps/web` 1860; Tower e2e 9;
  - the whole Machine Manager browser config, 94 (4 opt-in skips).
- Strays: none.

## Verify (2026-12-13, after the human approved the pr gate at b110aa4; verify-approval not asked)

- **What I ran.** The PR head's own build, b110aa41a plus porch's status.yaml commits only, rebuilt
  from scratch with `npm run build`.
  - It ran as a scratch Tower: its own port, agent-farm, socket and home directories, the stub Machine
    Manager, `/bin/sh` as the shell. Not the live Tower.
  - A headless browser drove it through `playwright.machine-manager.config.ts`, the spec-2225 suite.
    That is the user's path at 1280 × 800, at 390 × 844, and behind Codev Cloud's `/t/<tower>/`
    prefix:
    - open the machine page and press + Shell;
    - type `pwd` in the shell, which prints the home directory;
    - open a second shell and reload;
    - stop Tower and start it again;
    - Close a shell, and its process ends;
    - type `exit` in one, and it goes from the list.
- **What I saw.** 7 passed.
  - I looked at the desktop and phone screenshots myself. They show the strip (Machine Manager,
    Shell 1, Shell 2, + Shell), Shell 2 chosen with its Close button, and the shell's own screen,
    where `echo "SECOND" "SCREEN"` printed `SECOND SCREEN`.
  - The right half shows main's renamed Attention tab, so the merge is in.
- Strays after the run: none.
