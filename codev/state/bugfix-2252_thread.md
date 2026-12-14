# bugfix-2252 thread

Issue #2252: the Machine Manager's record loses the running conversation when the session id
changes; the conversation view is empty and a restart would not resume.

## Investigate (2026-12-13)

Evidence read on the owner's machine, read-only (the database with `sqlite3 -readonly`, file
names in the Machine Manager's project folder, `ps` argv, Tower's log). Session ids are called
A, B and C here, as in the issue.

How the record went stale, in order:

1. **A restart minted A.** The Machine Manager was restarted (stop, then start about 100 ms
   later). The start's session-holder check found the stored conversation C held by a process
   it called foreign, so the launch minted A and recorded it. Tower's log has the "held by a
   foreign process; minting a fresh session" line in the same second as the stop.
   *Correction (later the same day):* I first told the architect the holder was the harness the
   stop had just ended, still exiting. Tower's log says otherwise: the stop's tree kill reported
   the session exited about 100 ms before the holder check ran. So the holder was a process
   outside the killed tree whose arguments named C. What it was cannot be told now. One
   candidate is one of Claude Code's own background processes, which carry a session id in their
   arguments and live outside any shellper. The fix does not depend on which: the start now
   waits for any holder and refuses rather than mint over it.
2. **The harness moved itself back to C.** The running harness process has the same pid and
   start time as its first launch, but its argv now reads `--resume C` plus model, permission and
   allowed-tools flags Tower never passed: Claude Code re-executed itself onto C. A never got a
   transcript, and C is the only transcript in the home's project folder. That Machine Manager
   had no lifecycle reporter (no `--settings` in its launch; it predates Spec 2245), so nothing
   told Tower.
3. **Each reconnect minted over it.** `buildMachineManagerRestartOptions` calls
   `resolveMachineManagerLaunch`; stored A has no transcript, so it mints and persists a fresh
   id. Today's reconnect wrote B, and the record's `updated_at` is that reconnect's second.
   The architects' reconnect bake deliberately does not persist a minted id (tower-utils.ts,
   #2066: "the reconnected harness may still be the one that writes it"). The Machine Manager's
   copy diverged.

Find-first answers:

- **Do reports carry the current session?** Yes. Every lifecycle report carries the hook's
  `session_id`. SessionStart and UserPromptSubmit also carry `transcript_path`.
- **How do workspace agents follow a change?** Only in memory. The agent-state store keeps the
  newest session, and the conversation view reads the store first, then the launch session.
  Nothing persists a reported session for architects either: only Tower's own launches write
  the architect row.
- **Does a Machine Manager started on this build (with its reporter) keep the record current?**
  No. Its reports go only to the in-memory machine-scope store (`MachineManagerAgentState`), and
  nothing writes the `machine_manager` record from a report. So the gap is general. A `/clear`
  leaves the record on the old conversation, a Tower restart empties the store (the view falls
  back to the record), and the reconnect mints over a record whose session has no transcript.

The Claude Code docs, as checked: `/clear` starts a new conversation, and `--resume <id>` keeps
`<id>` (only `--fork-session`, `/fork` and `/branch` make a new one). In-session `/resume`
switches conversations, and `/compact` continues the same one. SessionStart fires for each of
these with `source` set to startup, resume, clear, compact or fork. The docs do not say whether
a running process re-executes itself; this one did.

Adjacent finding, sent to the architect as their call: the restart race in step 1 (a restart's
start minting over a conversation another process still held) is how C was lost first. The
architect put it in this PR: a bounded wait, then fail closed.

Fix plan, sent to the architect before any code:
(a) A reconnect never persists a minted id.
(b) An applied Machine Manager report whose session differs from the record writes it to the
    record.
(c) At reconnect, a stored session with no transcript is replaced by the one transcript in the
    home's project folder written since that shellper started. With none, the stored id stays.
    With several, it also stays: never guess, and mark the conversation undetermined.
(d) The view says "Conversation not found for this session" when undetermined.

## Fix (2026-12-13)

The architect approved (a)–(d) and added the restart race to this PR: a bounded wait, then fail
closed, because a refused start can be retried and a lost conversation cannot be recovered.

What went in:
- **Reconnect never mints over a stored conversation.** `buildMachineManagerRestartOptions` keeps
  a stored id that has no transcript, as the architects' reconnect does (#2066). Only a null
  record, or `CODEV_SKIP_RESUME`, is minted and persisted at reconnect.
- **The record follows reports.** An applied Machine Manager lifecycle report naming another
  session writes it to the record (`followReportedSession`, subscribed to `AGENT_LIFECYCLE_EVENT`
  on the machine-scope store).
- **Reconnect regains a lost conversation.** If the stored session has no transcript, the
  reconnect looks for transcripts in the home's project folder written since the shellper
  started (`writtenSince` on the Claude harness). Exactly one is adopted into the record. With
  none, the record is kept. With several, the record is kept and the conversation is marked
  undetermined. This is the path for an already-affected machine: nothing to do after
  installing, because the next Tower reconnect finds the one live transcript.
- **The view says so.** An undetermined session with no record sends `undetermined: true` on the
  stream's `session` event. The page then shows "Conversation not found for this session. The
  terminal shows what it is doing." instead of "No conversation yet…".
- **Restart race.** A start that resumes waits up to 10 s for any foreign holder of the
  conversation. If one is still there, the start fails and the record is untouched.

The architect then asked that a refused start leave a way forward, since a long-lived holder
(e.g. a Claude Code background process) would refuse every restart:
- The failure names each holder as its pid and a shortened command (paths cut to their last
  part, long words to 8 characters, at most 40 characters). It says the conversation was kept,
  and ends "End that process, or run `afx manager start --new-conversation`".
- Telling holders apart in general is not reliable, so it is not guessed. Background-process
  argv shapes are undocumented, and a wrong guess puts two writers on one transcript. The one
  reliable case is Claude Code's documented `--fork-session`: the id after `--resume` is only
  the fork's source, and the process writes a new conversation. That case no longer counts as a
  holder. The rule lives in the shared `cmdlineHoldsSession`, so architects benefit too: they
  resume beside a fork instead of minting fresh. Tests cover both sides.
- The way on is a CLI choice: `afx manager start|restart --new-conversation` (route
  `?conversation=new`). It records a new conversation in place of the held one, whose
  transcript stays on disk unresumed. There is no page control: the architect ruled that a
  person with only the page has the machine shell and the architects for the CLI.

Existing behavior changed: Spec 2041's "held by a foreign process: a fresh conversation" is now
a refusal after the wait, for every start that resumes, including Tower's boot start. That test
was removed from the launch-rule unit tests; the start-level tests cover the refusal.

Environment notes: the worktree had no `node_modules`. I installed with
`pnpm install --offline --frozen-lockfile` (local store, no downloads) and built the workspace
packages, because the spawn tests need the package's bundled skills (`pnpm build`).

## Tests (2026-12-13)

- **Without the fix:** with the pre-fix sources put back temporarily (then restored from HEAD),
  20 of the new tests fail. They cover the reconnect, report following, holder wait, way on,
  fork rule, wording, CLI and stream.
- **Unit suites:**
  - codev: 16,793 pass. The 5 skill-parity failures were mine and are now fixed: the fourth afx
    skill copy at `.codex/skills/afx/` was out of sync, and the shipped-skill hash list was
    regenerated.
  - SDK: 626 pass.
  - web: 1,889 pass.
- **Web suite on Node 26:** the suite fails 255 tests (AgentPane, MachineManagerPane, Terminal
  and others) because Node's own experimental `localStorage` shadows jsdom's. With
  `NODE_OPTIONS=--no-experimental-webstorage` all pass. CI runs Node 22. This is environmental
  and not touched by this PR.
- **E2E on scratch Towers:**
  - vitest: 3 tests pass. A conversation change then a Tower restart regains the conversation,
    nothing is minted, and a crash relaunch resumes it. A restart with a holder that lets go
    resumes. A holder that stays gets the refusal, and `?conversation=new` is the way on.
  - Playwright, the Machine Manager suite: my pane test passes at 1280 and 360 px. The way-on
    sentence takes two lines at 360 px.
  - I first placed the pane test in a new file. It sorted first, left the off Tower stopped,
    and broke Spec 2041's test 24, which expects that Tower off. It now lives in the Spec 2104
    file, which already leaves that Tower stopped.
- **Pre-existing failure:** Spec 2045's "the tree, from fixed reports" failed at my branch point.
  Bugfix #2250 made the counts off Overview and Attention come from `/api/machine`, and the
  fixture only routed the decisions read. The architect asked me to fix it here as its own
  commit. The fixture's `/api/machine` now carries the fixture's workspaces, counted as the real
  route counts them. No real case loses a chip: both routes count the same unruled items from
  one shared read.
  After the fix, the tree test passed. It had been masking a second fault: the next test in the
  same serial block (360 px) hit `route.fetch` on a page that had already closed. A poll was
  still in flight when the test ended. An `afterEach` now calls `unrouteAll({ behavior:
  'ignoreErrors' })` to drop it. The whole file passes: 33 tests, 4 skipped (the screenshot-only
  tests). This is its own commit.

## Review round 1 (2026-12-13)

- **Codex: REQUEST_CHANGES, three points, checked against the code.**
  1. Holds: under `CODEV_SKIP_RESUME`, a reconnect kept an unowned recorded id. It now mints, as
     the comment says. The reconnect also no longer looks for the running conversation under that
     flag, because a record it wrote would be overwritten by the minted one.
  2. Does not hold. A start passes no `keepUnownedId`, so a recorded id with no transcript gets a
     freshly minted id, never `--session-id <recorded>`. The cited test now asserts the minted id,
     so this is pinned.
  3. Holds. The adoption wrote the record before `reconnectSession` had confirmed the shellper and
     its identity. It is now split:
     - `findRunningConversation` reads only;
     - the restart options take the found id as `runningSessionId`;
     - the record is written once the shellper has answered.
     New test: a dead row and an identity-refused row both leave the record untouched.
  Both new tests fail against the previous code.
- **Claude: APPROVE.** Its notes:
  - the skip-resume comment, which is point 1 above;
  - a Restart while the conversation is undetermined starts a new one. This is unavoidable when
    it is not known which of several it was in; it is named under known limits.
  - the Windows run, which I am watching.
- **The architect (their Codex integration review), two changes:**
  - **The fork rule is removed.** It was tested on the flattened command line, so the text
    `--fork-session` inside another argument would have hidden a real holder, in the check
    architects share. Argument boundaries cannot be recovered from a flattened POSIX command line.
    A fork's source counts as a holder again, as at the branch point; the refusal plus
    `--new-conversation` is the way on. The only remaining change to the shared check is
    `foreignPids`, which names the holders.
  - **A holder is shown and logged as `pid N (program)` only**, never an argument, because
    arguments can carry a token or prompt text. A test with a token-like argument pins this. The
    screenshots were retaken.

## Review round 2 (2026-12-13)

- **Codex: REQUEST_CHANGES.**
  - The holder's program was taken from argv[0], which a process sets as it likes, so a secret
    could still reach the page and the log. It now comes only from the census's `program`,
    which the kernel reports and arguments cannot change; where that is unread, only the pid is
    shown. The census reads it on macOS for every process and on Linux for shellpers only.
    `describeHolder` no longer reads the command line at all. A test whose argv[0] is a token pins
    this. Linux CI shows `pid N` for a node holder, so the expectations accept both forms.
  - Its other points were the PR body and the run links, which were stale. Both are rewritten.
- **Claude: COMMENT.**
  - The stale body: rewritten.
  - The CLI test's example reason still had the old argument-bearing shape: updated.
  - A reap of our own superseded shellper that fails now refuses a resuming start instead of
    minting. This is the same fail-closed choice as for a foreign holder, since that shellper may
    still have the transcript open. It is named in the body's "existing case" section; no retry
    path was added.

## Review round 3 (2026-12-13)

- **Codex: REQUEST_CHANGES, two fail-open paths. Both hold.**
  1. **The restart options still wrote a minted id before the reconnect confirmed the row.** This
     applied to a missing record or `CODEV_SKIP_RESUME`. `machineManagerRestartPlan` now returns
     the restart options and `toRecord`; the reconnect writes it only once the shellper has
     answered. A dead or identity-refused row leaves even a missing record alone.
     Codex also asked to defer until the new launch happens. Not done: for a harness with no
     reporter, an unrecorded minted id would make the next crash relaunch run `--session-id <id>`
     again over its own transcript.
  2. **An unreadable process census let a resuming start go ahead blind.** It now keeps trying
     through the same bound, then fails, keeping the conversation. The words are short enough for
     a phone, and the reason goes to the log. A start that would not resume still skips the check.
  The new tests fail on the previous head and pass now. One mocks the census to fail twice and
  then recover (it resumes); the other has it never recover (it refuses, and `--new-conversation`
  still starts).
- **Claude: APPROVE.**
  - **Non-blocking, fixed here:** `--new-conversation` skipped the #1224 reclaim of our own
    superseded shellper, which could leave two Machine Managers. The recorded id is now settled
    with `resuming` false, so the reclaim runs; the test shows the check runs on that path.
  - **Fixture nit:** "no Decisions file at null" now names the workspace.

## Review round 4 (2026-12-13)

- **Codex: REQUEST_CHANGES.** It holds.
  - A start that resumed nothing ignored a failed reclaim of our own superseded shellper, so
    `--new-conversation` or a transcript-less start would run a second Machine Manager. The same
    happened when a foreign holder stopped the shared reconcile from reaping it.
  - Now any start whose own superseded shellper is still running fails, resumed or not. The words
    name it; `--new-conversation` is not offered, since it would not help.
  - Test: the census mock adds a POSIX fixture of our own shellper beside a foreign holder, so
    nothing is reaped. On the previous head that start ends `running`; now it refuses. The test is
    skipped on Windows, where a POSIX fixture is not read as one.
  - Its other point: the comment above `settleConversationHolders` was stale. Fixed.
- **Claude: APPROVE.** Nits, all fixed except the last:
  - the same stale comment;
  - the intent of the early `toRecord` assignment, now commented;
  - a stray blank line in the Spec 2041 test;
  - the body heading, which stays "Problem" (the owner's bugfix format).

## Final-head CI on eaecab404 (2026-12-13)

Review round 5: codex COMMENT (no code defect), claude APPROVE. CI on that head:

- **Windows Unit tests: 2 failures, both mine, and a real gap.** Windows' process census caches
  its table for 2 s.
  - The restart-race test's holder appeared within 2 s of the previous read, so the start
    resumed without seeing it.
  - In the other direction, a holder killed a moment before was still listed, and the next start
    refused falsely (that test's bound is 1 s).
  - Fix: the Machine Manager's holder check reads the census fresh. `listProcessEntries` takes the
    census read options; POSIX always reads fresh, and the architects keep the cached read. A test
    asserts every read in the restart race is fresh.
- **Dashboard-e2e, Machine Manager page suite: my pane test.** At 360 px on Linux, the way-on
  sentence took 3 lines: Linux's wider DejaVu font, and `pid N` without a program name, moved
  where it began.
  - Fix: each refusal now gives its way on as a line of its own (`\n`, with `white-space:
    pre-line` on the failed status only). From the left edge, 65 characters take 2 lines even in a
    wide font.
  - Measured locally with Verdana (DejaVu's metrics family) on the status: 2 lines. The CLI and
    the log now show the way on as a second line.
- **Dashboard-e2e, Firefox: "SC2.2: the draft and the history survive a reload" failed on all 4
  tries.** It passes on main's daily run.
  - This PR's web changes do not touch the composer or draft saving. SC2.2 opens a found
    session, whose stub frame and view are unchanged.
  - It cannot be run here: the web package's Playwright wants Firefox build 1511, only 1522 is
    installed, and a download needs the owner's word.
  - My added conversation-live test shares no state with it: `resetFixtures` resets only the
    entry fixtures' clock, which the other scenarios reset the same way, and conversation ids come
    from a separate counter.
  - Main's passing daily run is an ancestor of this branch's base, with no conversation-page
    change between them.
  - Watching the re-run on the final head, and another builder's run on its own branch.
- Re-run here after the changes:
  - the unit tests: 24 for this fix, 60 for the pane;
  - the pane suites (spec-2041-two-pane, spec-2104): 10 pass;
  - the scratch-Tower e2e: 3 pass.
  - The screenshots were retaken.

## Review round 6 (on d4bcee61a)

- **codex: REQUEST_CHANGES, one point, real, in the shared reap.**
  - `reapShellpers` sent SIGKILL, waited its grace, and returned without checking. Its own comment
    says it confirms the death, but it never acted on that.
  - So one of our own shellpers that outlived SIGKILL counted as reaped. A Machine Manager start
    (`--new-conversation` included) made a second one beside it, and an architect resumed beside it.
  - Fix: a target still alive after the SIGKILL grace is a failed teardown. Each caller then does
    what it already does for one:
    - an architect mints fresh;
    - the Machine Manager refuses with `earlierManagerRunningWords`;
    - the zombie reap in `tower-instances` already checks survivors itself, and now names the reason;
    - the husk sweep rejects, as documented.
  - Tests:
    - `reapShellpers` rejects naming the survivor;
    - architect side: reconcile mints fresh;
    - Machine Manager side: a start refuses, resuming and in a new conversation (signals stubbed,
      nothing signalled).
    - All of them fail on the previous head.
- **claude: APPROVE.** One of its non-blocking notes is fixed in place: a harness with no resume
  (codex, opencode) no longer had its recorded id cleared at reconnect, a quiet change from the old
  `persistSessionId(null)`.
  - `toRecord` is now `undefined` for "nothing to write" and `null` for "clear it", as before.
  - A test for it fails on the previous head.
  - Left as they are: the refusal names our own pids, not the foreign holder (round 4's choice);
    a refused start raises no notification; `sessionsWrittenSince` has no direct unit test (it is
    covered through the reconnect tests).

## Review round 7 (on 90e68d7e8)

- **codex: REQUEST_CHANGES, real, and a regression of this PR's own making.**
  - Under `CODEV_SKIP_RESUME`, the reconnect records a new conversation B for the next run, as
    before. The harness still running in the skipped conversation A then reports A.
  - `followReportedSession` wrote A back, and a crash relaunch resumed it, which is the very
    conversation the operator asked to skip. Before this PR, reports never wrote the record.
  - Fix: under the hatch the record names only what Tower launched, as before #2252. The view and
    the in-memory store still follow reports. When Tower restarts without the hatch, the
    reconnect's transcript search regains the running conversation.
  - The architects never follow reports, so this does not touch them.
  - Test: codex's scenario (reconnect, a report of the skipped conversation, a crash). It fails
    without the guard.
- I edited the tree while the round-7 claude review was still running. This change gets a full
  round of its own.
- **claude (round 7): APPROVE.** Fixed in place: three or more holders read "pid 1, pid 2 and
  pid 3" in the words and the log alike. Its note on the regain after a harness relaunch is now in
  the PR's known limits. Left as they are:
  - the reap's grace as a verdict: the intended fail-closed direction;
  - a pid whose SIGKILL threw appearing twice in the reap's message: both facts are true.

## Review round 8 (on 2b4881e64)

- **codex: COMMENT.** No code change requested; the final-head runs were still in progress.
- **claude: APPROVE.** Fixed in place: `reapShellpers`' doc comment still said it resolves when the
  SIGKILL grace elapses, which round 6 made a rejection. It now says so, and names what `isAlive`
  counts as alive (EPERM, a zombie not yet waited for). Left as they are:
  - the census read up to about 40 times in the 10 s wait (on Windows, each read is a PowerShell
    census);
  - a refused boot start is silent apart from the pane and the CLI (the architect ruled out a page
    control).

## Review round 9 (on fc9f27a23), and the last dashboard fault

- **codex: APPROVE. claude: APPROVE**, with non-blocking notes:
  - With a foreign holder and our own earlier shellper both present, the first refusal offers
    `--new-conversation`, which then refuses with the earlier-Manager words. The other way it
    offers, ending the foreign process, works.
  - Windows polls a fresh census every 250 ms within the wait.
  - A surviving husk makes the husk sweep throw, hiding the ones it reaped. Callers catch it, and
    before this PR the survivor was reported as swept.
- **The d4bcee61a runs:**
  - Windows passed.
  - dashboard-e2e: every conversation suite passed in all three browsers, Firefox's SC2.2 included,
    so its 4/4 failure on eaecab404 was not this PR. The architect reads it as the leaving-page save
    not always happening in Firefox, and filed it as its own issue. It stays named in the PR.
  - My pane test failed again on Linux: the way on took 3 lines even on its own line. Beside the
    Start button the status has about 265 px. By DejaVu Sans' advance widths that should be 2 lines,
    so the runner's font or box differs, and I cannot see which from here.
- **Fix:** the failed status takes a row of its own at the header's full width, under the title and
  buttons, as the sign-in note does. Other states are unchanged.
  - At 336 px, 2 lines hold for fonts up to about 9 px a character.
  - On a Mac: the phone shows the way on in 2 lines, and desktop shows it in 1.
  - The fit assertion now prints the measured box, the font and each line's rectangle, so a CI
    failure says why.
  - The pane suites pass, spec-2225's header measurements included (19 tests).

## The pr gate and the merge (14 December)

- Both reviewers were clean on the final code head df5c6a759 (codex COMMENT with no code defect,
  claude APPROVE). Windows 49179542784, dashboard-e2e 49179545692 and every push check passed
  there.
- The human approved the pr gate. The architect relayed it: ruled through the Attention tab at
  00:16 UTC, 14 December, in the word "approve". I ran
  `porch approve bugfix-2252 pr --a-human-explicitly-approved-this`, and porch wrote its final
  record.
- The merge is a merge commit, never squash, of the head `codev check pr` reports CLEAR. That head
  differs from the approved one only in porch's status.yaml and this thread.
- Nothing of mine runs from this folder or the scratch folders. The two `codev-peers-e2e` folders
  in /tmp date from 11 December, before this work began.
