# Review: A shell on the machine, opened from Tower's machine page

## Summary

Tower's machine page can now open shells on the machine that belong to no workspace. **+ Shell**
in the left pane opens one in the home directory. Shells are listed in a strip beside the Machine
Manager, survive a Tower restart and a reload, and close after a question in their own line. The work
took four plan phases in one branch:

1. the records: a database step lets a shell have no workspace, and every reader of the terminal
   records tells it from the Machine Manager;
2. Tower: a module that opens, lists, reconnects, renames and closes machine shells, and its routes;
3. the page: the strip;
4. the proof: the issue's "done when" in a browser at both widths and through a path prefix.

## Spec Compliance

In a browser on a scratch Tower (`e2e/spec-2225-machine-shells.test.ts`, run by the Machine Manager
Playwright config, so dashboard-e2e.yml runs it), at 390 × 844 and 1280 × 800:

- [x] With no shell: no strip, the phone's button is "Machine Manager", and + Shell is the only
      addition. With a short state every other part of the page has the same box with and without
      it. With a long state at desktop width only the state's own wrapping changes (Phase 4; the
      criterion narrowed, see Deviations).
- [x] The strip and "Manager and shells" come with the first shell and go with the last (Phases 3, 4).
- [x] + Shell opens a terminal, puts the cursor in it, and `pwd` prints the home directory (Phases 2–4).
- [x] A second + Shell opens Shell 2. After a reload both are listed and each replays its screen (Phases 2–4).
- [x] After a Tower restart both are running, with the same ids and their screens. The page recovers
      by itself (Phases 2, 4; e2e checks the processes).
- [x] Close asks first; Cancel, Escape and the focus leaving keep the shell. Close ends the shell, a
      background `sleep` it started and its session process, checked by pid. The entry to its left
      is chosen (Phases 2–4).
- [x] A shell that exits goes from the list, including one that exited while Tower was stopped (e2e).
      A page that had it chosen says "Shell N has ended.". When the last shell exits at once, the
      Machine Manager is shown at once with that line until a click (Phases 2–4).
- [x] The entry chosen before a reload is chosen after it, else the Machine Manager. Only the chosen
      terminal's socket opens (Phases 3, 4; `paneChoice.test.ts`).
- [x] All of the above behind Codev Cloud's `/t/<tower>/` prefix stand-in: every request and socket
      is under the prefix, none is refused, and there is no CSP violation. Run at 390 × 844; desktop
      width was not repeated through the prefix (Phase 4).
- [x] At 360 px with five shells, the page does not scroll sideways, + Shell is fully in view, the
      strip scrolls inside itself, and a long name is cut with an ellipsis (Phase 4).

On any Tower:

- [x] Starting or restarting the Machine Manager or Tower ends no machine shell, and machine shells
      leave the Machine Manager alone. Covered by the e2e and by `spec-2041-machine-manager-controls`:
      a Start with a dead and a live machine shell's row leaves both, and against the old query that
      test fails (Phases 1, 2).
- [x] The startup passes that drop stale rows ("workspace no longer exists", "temporary") leave a
      machine shell's row alone (`spec-2041-machine-scope-readers`, Phase 1).
- [x] At the terminal limit, + Shell gives the plain message and starts nothing. The module test uses
      a real terminal manager at a small limit, and the route test checks the 503 and its sentence.
      The count includes the recorded machine shells Tower does not hold, so an unreachable shell
      counts too (the architect's integration review). Not reached end to end (Phase 2; see
      Deviations).
- [x] Without the key, with a wrong key, and with a Host Tower does not accept, the three new requests
      get exactly the workspace shell route's answer (e2e, Phase 2).
- [x] No source behind another Tower's reads, nothing sent to Codev Cloud, and `GET /api/terminals`
      holds a machine shell's id or name (e2e, `tower-tunnel.test.ts`, `peer-path-cases.test.ts`, Phase 2).
- [x] `afx rename` inside a machine shell renames it through that Tower, keeping its number; a name
      another machine shell has gets "-1" (e2e with the built CLI; module test, Phase 2).
- [x] `DELETE /api/terminals/<id>` on a machine shell goes to the same Close, and keeps the record
      of one that can't be ended (routes test, Phase 2).
- [x] A workspace shell is told its Tower's port, `CODEV_TOWER_PORT` (routes test, Phase 2; the
      adjacent fix).
- [x] A machine shell's environment has none of the removed variables and all the added ones
      (module test; e2e prints the shell's environment, Phase 2).
- [x] The database step keeps every row of every type byte for byte, and the indexes and other schema
      objects. A failed step leaves the old table, and a second run does nothing
      (`spec-2225-migration-v31.test.ts`, Phase 1). The architect then ran it on a copy of a
      real database: row counts unchanged, integrity and foreign keys clean.
- [x] The Windows workflow and the dashboard workflow pass on the branch. Both ran on 76fa8ce19, the
      PR review's fix; the later commits are docs and porch's record only:
      - Windows run 48857304108: the native Windows machine shell test and the full suites;
      - dashboard-e2e run 48857308738, including this suite's 7 browser tests, with two flaky tests
        named below.

      The PR's Tests and CLI workflows pass on the head.

## Deviations from Plan

- **Phase 1.** The plan held. The Machine Manager's reconcile hook is renamed
  `adoptMachineManagerSessions`, since it no longer gets every machine-scope row.
  `workspaceShellpers` and `recordedMachineManagerSession` are exported for tests. The #2199 test's
  Machine Manager row said `type: 'shell'`, which only the old CHECK made harmless; it now says
  `'machine-manager'`.
- **Phase 2.** Done as two commits in one phase (the module, then the routes) rather than the two
  phases a plan reviewer proposed, so the phase numbering the architect uses stayed. The e2e does not
  reach the terminal limit: Tower's limit is a fixed 100 with no override, so reaching it would start
  100 shells on the machine. Unit and route tests cover it instead.
- **Phase 3.** Changes not in the plan's file list:
  - an `autoFocus` prop on the shared `Terminal` (default off, its own test), so + Shell puts the
    cursor in the new shell;
  - Close's question uses React Aria buttons, as Stop's does: Safari does not focus a clicked button,
    so a plain button would have cancelled the question on a phone;
  - the pane records a shell closed here, so a close is never shown as "has ended".
- **Phase 4.**
  - *A product fix the browser found* (aa44fe5fa): after a reload with a shell remembered, the pane
    mounted the Machine Manager's terminal until the first list came, then dropped it. That opened a
    socket for nothing, against "only the chosen terminal is connected". About one desktop run in
    three, xterm 5.5 also threw on the disposed terminal's pending `syncScrollArea`. The Machine
    Manager's line now stands in, with no terminal, until the list answers.
  - *The spec's "+ Shell line no taller" narrowed.* With a long Machine Manager state at desktop
    width, + Shell takes about 75 px of the state's width and the line grows. No plain CSS keeps
    + Shell in the line and the line never taller. The architect accepted the recommendation:
    "no taller while the state fits beside it; a long state may wrap a line or two more at desktop
    width". The suite asserts equality for a short state and, for a long one, that only the state's
    own wrapping changes. The desktop long-state screenshot is in the PR.
  - *A Windows unit test corrected* (d0658e3af): on Windows a machine shell runs the machine
    config's shell (PowerShell by default), not `$SHELL`.
  - Main merged twice in this phase: PR #2228 (one conflict in `Terminal.tsx` props, both sides
    kept) and PR #2227 (clean).
- **Review phase.** Main merged twice more: PR #2231 (clean) and PR #2233 (Spec 2209, the Attention
  tab). PR #2233 took database step 30, so this branch's step is now **31**:
  - the step, its marker and its temporary table are renumbered;
  - `spec-2225-migration-v31.test.ts` is renamed;
  - the step-number tests, main's `spec-2209-migration.test.ts` included, expect 31 and the step's log
    after v30's.

  The other conflicts were documentation: `arch.md`'s landing page paragraph (main renamed Decisions
  to Attention; both kept) and three lessons beside main's. None changes what this branch builds.

## Consultation Feedback

Two reviewers: `.codev/config.json` narrows `porch.consultation` to Codex and Claude, so Gemini was
not run. ASPIR's default gives one spec round, one plan round and no review per plan phase. The PR
round follows `porch done` and is recorded below when it has run.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `DELETE /api/terminals/<id>` deletes the record even when the process outlived the
  kill, which conflicts with the machine shell's close. → **Addressed**: that route does exactly what
  the machine shell's close does, with a criterion that it keeps the record of one that can't be ended.
- **Concern**: Numbering and order after a rename are undefined. → **Addressed**: a shell keeps its
  number (stored as the role) whatever its name, the list is ordered by it, and renames run one at a time.
- **Concern**: Cut the workspace-shell `CODEV_TOWER_PORT` fix. → **Rebutted**: the architect accepted
  it; it is one line, and without it `afx` in a scratch Tower's shell talks to the live Tower.

#### Claude (COMMENT)
- **Concern**: Rename, deletion by the existing route, the adjacent fix and the remembered entry have
  no success criterion. → **Addressed**: each has one.
- **Concern**: The home directory is not pinned. → **Addressed**: the account Tower runs as (`$HOME`,
  `USERPROFILE`), not the Machine Manager's directory.
- **Concern**: Numbering after a rename. → **Addressed**, as Codex's second point.
- **Concern**: The limit must be checked before anything starts. → **Addressed**: said in the spec.
- **Concern**: + Shell's accessible name "Open a shell on this machine" breaks Label in Name. →
  **Addressed** after the architect's ruling at plan time: no `aria-label`, so the accessible name is
  "+ Shell"; the sentence is its `title`.
- **Concern**: "Not signed in" in the strip against "Not started" in the pane. → **Addressed**: the
  strip uses the words the Machine Manager's line begins with.
- **Concern**: 201 where the workspace route gives 200. → **N/A**: deliberate.
- **Cuts offered**: the 30-second retry spacing is kept, with the reason (Tower holds a lost
  connection's terminal 30 seconds), and the 16-character ellipsis figure is dropped.

### Plan Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: Run renames one at a time with opens and closes, and test it. → **Addressed**: the
  module serialises all of them, and there are tests for concurrent renames and interleavings.
- **Concern**: Wire `onPermanentClose` to a re-read, and test that the "has ended" line clears on a
  click or key. → **Addressed** in phase 3, with tests.
- **Concern**: The dependencies on PRs #2222 and #2213 are understated. → **Addressed**: phase 1
  names #2222. #2213 was already merged into the branch.
- **Concern**: The `sqlite_master` assertion and the bundle sizes go beyond the spec. → **Rebutted**:
  the architect asked for the indexes and triggers to be tested intact, and the sizes are the cost
  measurement the plan checklist asks for.

#### Claude (COMMENT)
- **Concern**: Phase 1's "Dependencies: None". → **Addressed**: it names #2222 and what happens if
  that PR is late.
- **Concern**: Invariant 12 and `arch-critical.md` would be false from phase 1. → **Addressed**: both
  edits moved into phase 1.
- **Concern**: The read "when a terminal's connection says it is gone" is missing. → **Addressed**.
- **Concern**: Four sentences with no test. → **Addressed**: each is named in `MachinePane.test.tsx`.
- **Concern**: POSIX `machineShell` differs from `workspaceShell()`. → **Addressed**: the plan says so
  and why; `workspaceShell()` is unchanged.
- **Concern**: What the adjacent fix's fallback branch gains. → **Addressed**: `CODEV_TOWER_PORT`
  only.
- **Concern**: Split phase 2. → **Addressed** as two commits, not two phases.
- **Concern**: A third copy of the reconnect. → **Addressed**: modelled on `adoptSessions`, carrying
  `capRingSeed` and `{ mirrorSeed, adopted: true }`. Nothing is extracted, because the copies differ
  where the risk is.
- **Concern**: A wrong citation for the -1 `exit`. → **Addressed**: it is `pty-session.ts:603-608`.
  The deliberate difference from the Machine Manager's `watchExit` is noted.
- **Concern**: The strip entry while the Machine Manager runs or is unread. → **Addressed**: it shows
  no word.

Both plan lanes warned that the tree changed during their run. This builder was the writer, starting
phase 1's database step; neither reviewer wrote anything.

### PR Review (Round 1)

#### Codex (COMMENT)
- **Concern**: No code defect found. The dashboard-e2e and Windows runs were still in progress. →
  **N/A** here: they are read before the `pr` gate and linked in the PR.
- **Concern**: The step (now 31) has not been run on a copy of a real `global.db`. → **N/A** for this builder:
  the spec's risk table gives that run to the architect, who has since run it (see the integration
  review below).

#### Claude (COMMENT)
- **Concern**: `!holdsSession(id)` after the replay is taken as "its program exited", at open and at
  reconnect. But the session manager also lets a session go when it declares the connection dead
  (`declareSessionDead` → `removeUnreachableSession`). A connection lost inside that window would
  delete the record of a shell still running, and its session process would then be swept as
  unrecorded at the next start. → **Addressed**: an open or a reconnect now records whether
  `session-exit` came for its id while it waited (`_exitWatch`), and only that exit removes the
  record. A session let go with no exit is answered `unreachable`, and its record is kept and tried
  again later.

  The reviewer's own fix, gating on `rowIsProvablyGone`, was not used: after a program exits, its
  session process stays alive until the next sweep, so a shell that exited would have been kept.

  Four new module tests: the connection lost during the replay at open, at reconnect and at Close,
  plus an exit heard during a Close's reconnect. The three lost-connection tests fail against the
  previous module.

  The reviewer suggests this path explains the one unexplained loss (see Flaky Tests). It cannot be
  shown to. With the process alive and its socket present, recovery sleeps 500 ms before its first
  check, and the replay wait is at most 500 ms. So inside that window the session manager lets a
  live session go only by an unexpected error in recovery.
- **Concern**: `chosenShellId` is exported but used only by tests. → **Addressed**: `MachinePane`
  uses it where it had inlined the same test.
- **Concern**: A `reconnectSession` that hangs would hold the queue and stall opens and closes. →
  **N/A** here, a follow-up: `ShellperClient.connect()` has no handshake timeout for any session
  (workspace reconnects at start included). That is the terminal transport, not this change.
- **Concern**: "A fifth" in `playwright.machine-manager.config.ts`'s header reads off by one. →
  **Addressed**: "A fourth Tower".
- **Concern**: The CI runs must be green before merge. → **N/A** here: they are, before the `pr` gate.

### Architect's integration review

- **Concern**: The terminal limit does not count unreachable machine shells. One drops out of the
  terminals Tower holds about 30 seconds after its connection is lost, while its process and record
  remain, so shells could be opened past the limit. → **Addressed**: the limit check adds the
  recorded machine shells whose terminal Tower does not hold. `TerminalManager.atLimit`, which this
  branch added and only this check uses, takes that count. The test for exactly that state failed
  first: "expected a refusal". A second test checks that a held shell is not counted twice.
- **Concern** (no change asked): whether "tries again within 30 seconds" shows during a terminal's
  15-second close grace. → **Addressed**, for the one path that did. A terminal stays `running`
  through the grace, so neither the list nor Close shows the sentence then, as the architect read it.
  But the open path added in the PR review's fix, a connection let go with no exit, answered
  `unreachable` with the sentence while its new terminal was still in that grace. That was up to
  15 seconds early, and the next read contradicted it. It now answers `running`, as the list does
  and as the spec defines the state (Tower holds its terminal). Its test was changed to match.
- The architect ran step 31 from this head's build on a copy of a real `global.db`: 30 to 31, every
  table's row count unchanged, integrity check clean, no foreign-key violations.
- The Windows run on that head ([49011157319](https://github.com/cluesmith/codev/actions/runs/49011157319))
  failed on two things:
  - **A test main brought in with PR #2239.** `hot-tier.test.ts` split `lessons-critical.md` on `\n`,
    which a CRLF checkout defeats. It now splits on `/\r?\n/`, the one-line change the architect asked
    for (aspir-2141 makes the same change).
  - **One of this branch's tests.** In each of the run's two test jobs, one route test failed with
    `read ECONNRESET` on its first request: "the module not wired yet" in one job, "answers the same
    through Codev Cloud" in the other. Both passed on every earlier Windows run.
    - The cause, inferred and not reproduced: the race Node's docs describe under
      `request.reusedSocket`. Through the default keep-alive pool, a test's first request reused the
      previous test's connection. On Windows the setup and teardown between them take seconds, near the
      server's 5-second idle close, so a request could go out as the server closed it. This Mac's Node
      closes a pooled socket a margin early and its loopback FIN arrives at once, so neither a scaled
      repro nor the suite shows it here.
    - The fix gives each request its own connection (`agent: false`), with no retry. It is applied in
      the route test and in the two tests that talk to a real Tower (e2e and Windows).

## Lessons Learned

### What Went Well

- Listing every reader of `terminal_sessions` in the plan, each with what it does with the new row,
  found the two readers that would have done harm. The startup reconcile and the Machine Manager's
  own lookup both took any machine-scope row as the Machine Manager's, so a machine shell would have
  been adopted as the Machine Manager, or ended, at the next Tower start. A test against the old
  query fails, which proves the test reaches the hazard.
- Deciding up front which event deletes a record. The session manager's `session-exit` fires only
  when the program exits. The terminal's `exit` also fires on a long-lost connection. With that
  rule, losing a running shell's row became a rule to test rather than a judgement made in each
  code path.
- The browser suite on a Tower it restarts itself found a product bug no unit test could: a terminal
  mounted for a transient state, then disposed.

### Challenges Encountered

- **A spec sentence CSS could not keep.** "The line is no taller" held for a short state but not a
  long one at desktop width. It was measured, the numbers went to the architect, and the spec was
  narrowed to what CSS can hold, instead of placing + Shell by script.
- **A test helper that sliced text by a byte count.** `startShellsTower` read the log's size in bytes
  and sliced characters. Tower's `→` and `—` moved the offset forward on every restart until it
  skipped the "listening" line. It now slices bytes, and a failed test keeps the Tower's log.
- **`/bin/sh` is bash on macOS.** History expansion read `!"` in a typed line as a history event,
  and the first e2e runs failed on the test itself.
- **Node 26 here, Node 22 in CI.** `apps/web`'s vitest needs `--no-experimental-webstorage`
  locally. This is already in lessons-learned.

### What Would Be Done Differently

- Keep the scratch Tower's log on any failure from the first run of an e2e suite. The one
  unexplained failure in about forty restarts (Shell 1's record gone after a restart) left no log,
  because the run folder was removed at teardown.

### Methodology Improvements

- A plan that adds a kind of row to a shared table should carry the per-reader table this plan did.
  Both plan reviewers verified it line by line, and it is what made "a reader missed" a low risk.

## Architecture Updates

- Routed: **hot** — `arch-critical.md`'s state fact now says a NULL `workspace_path` is the Machine
  Manager *or a machine shell*, and that readers branch on its type too (phase 1). The fact was
  edited in place, so the cap is unchanged and nothing was demoted.
- Routed: **cold** — `arch.md` Invariant 12 (the new CHECK); "The Machine Manager and Machine Scope"
  gains a **Machine shells** paragraph (program, directory, environment, one id, which events delete
  a record, the routes, the readers) and the reconcile's hand-off by type; the "Landing page"
  paragraph's left pane.

## Lessons Learned Updates

- Routed: **cold** — Testing — a test helper that measures a log in bytes must slice it in bytes;
  Tower's log lines carry multi-byte characters.
- Routed: **cold** — Architecture — choose the event that deletes a persistent session's record
  deliberately: a terminal's `exit` also means "connection lost", and only `session-exit` means the
  program ended.
- Routed: **cold** — UI/UX — while the choice is still being read, mount no terminal; a transient
  default opens a socket for nothing and can trip xterm's disposal.
- No hot-tier change: these are subsystem-narrow, and the hot tier already carries the cross-cutting
  rule (machine scope readers branch on type).

## Flaky Tests

- `packages/codev/src/agent-farm/__tests__/spec-1448-hold.test.ts`, "a worktree list that fails
  after the change is reported, for hold and unhold": timed out at 5 s once, during the phase 4 unit
  run while the machine was heavily loaded. It passed twice alone. Pre-existing, nothing of this
  change; left running.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-823-builder-attribution.test.ts:193`, "N=3 —
  attribution renders for three sibling architects": flaky, passed on retry, in two of this branch's
  three dashboard-e2e runs. It flakes the same way on other branches' runs the same day (spir-2209,
  air-2229, bugfix-2210). Pre-existing; left running.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2045-machine-view.test.ts:783`, "Stop asks in the
  row first…": flaky once in dashboard-e2e run 48857308738, and passed on retry. The first attempt's
  read after a workspace's Stop failed with "Tower did not answer within 10 s" where "still shows it
  running" was expected. It passed in this branch's other two dashboard runs and locally. It was not
  seen in main's last four scheduled runs or in other branches' runs. This branch changed only that
  file's count of the Machine Manager's buttons (`.codev-mm-pane__controls`), not this test's steps,
  and nothing in the read it timed out on. Left running.
- Not a flaky test, but unexplained: once in about forty restarts by the browser suite (a phone
  run, before the phase 4 fixes), Shell 1's record was gone after the suite's Tower restart. Shell 2's
  was kept. It has not recurred. Reading the code, nothing deletes a machine shell's row at a graceful
  stop. The suite now keeps the Tower's log on any failure. The PR review found one path that could
  delete a running shell's record at a restart: a connection lost during its replay, taken for an
  exit. It is closed now. That it was the observed loss cannot be shown; see the PR review round.

## Follow-up Items

- An exited machine shell's session process stays until the next start's orphan sweep, as every
  exited shell's does (#905, #1198). Not changed here.
- `ShellperClient.connect()` has no handshake timeout. A session process that accepts the connection
  and never answers would hold any reconnect: a workspace's at Tower's start, and a machine shell's,
  where it would also hold opens and closes behind it (PR review). This belongs to the terminal
  transport.
- Renaming from the page, a command to open or attach to a machine shell, and the Machine Manager
  opening shells itself are all out of scope by the spec.
