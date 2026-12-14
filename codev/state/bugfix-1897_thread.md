# bugfix-1897 thread

Issue #1897: an idle architect's messages held as `busy:no-composer-marker` until something
repaints its screen (first seen as a bare ESC, lately as a person opening the terminal).

## 2026-12-14 investigate

Brief from the architect: find before fixing, report before writing the fix; evidence read-only
and local; nothing from another workspace's terminal output goes into anything committed. So this
entry gives the mechanism and the shapes, not the evidence itself.

**The newest field case is an agy session, not Claude Code.** Its session process (the
shellper) started a day before #2234's fix merged. A running shellper keeps the code it started
with, so it still has the old `broadcast()`: once `socket.write()` to Tower returns false, every
later output frame is dropped until the socket drains. Its shellper log records those pauses at
exactly the moments of the holds: during both of Tower's redraw asks, when a person opened the
terminal, and across the asks after the next Tower restart.

**Replay through the gate's screen model** (`SessionScreen` + `classifyBuffer` +
`describeScreenShape`, agy profile, at the terminal's size; a scratch script outside the repo):
agy answers every resize with a whole-screen repaint (erase screen and scrollback, home, reprint
the transcript, the composer last), hundreds of KB each. Tower's terminal log for the session
holds dozens of escape sequences cut mid-parameter, xterm reporting a parse error at each, and
many of them sit about 72.7 KB into a repaint: 64 KiB of stream high-water mark plus 8 KiB of
socket buffer, the point where `write()` first returns false. Everything after it is lost, and
the composer is at the end. At each cut the model holds reprinted transcript, the cursor low, no
composer row: the shape Tower logged at the holds. The log's last repaint is cut at that point,
so the model ends with no composer, and the message waiting now is held.

That is why the asks cannot help such a session: each ask makes agy send another repaint far
larger than 73 KB, and the old shellper cuts it at the same place. A person opening the terminal
sends the same kind of repaint, and it works only when the tail happens to arrive after a drain.
Nothing Tower does stops an old shellper dropping; restarting the agent's session moves it onto
the fixed one (the #2234 thread said the same). Claude Code draws small diffs and old shellpers
running it rarely pause at all; agy pauses on every repaint.

**The original Claude Code cases (November) have another cause, or at least one of them does.**
For one of the three sessions the shellper log survives: it records no backpressure pause in its
whole life, and there was no Tower restart that day, so Tower's copy received every byte the app
wrote. Tower's terminal logs for those sessions, and the other two shellper logs, have since been
removed, so those holds cannot be replayed. Either the app really showed no input box until a key,
or Tower's copy differed from the real screen without any lost byte. Settling which needs a real
Claude Code session ending a long turn on a long final message, which needs the architect's word.

Also seen: `@xterm/headless` throws (`write data discarded`) when more than 50 MB is queued for
parsing. The replay script hit it by feeding a whole log at once; Tower's log shows it has never
happened in production, so it is not this bug.

Reported to the architect with a proposed scope; waiting for an answer before writing any fix.

## 2026-12-14 fix

The architect's answers, in order. First: name the old-session-process case on every surface,
notice an architect's stuck mail, and put the terminal log's length in the gate's log lines; no
real Claude Code repro (the November shape stays open). Then the owner's word changed the cut: the
owner keeps finding these agents ready, so naming the cause is not enough, and the hold must end
without a person and without a restart. The architect asked two questions in order.

**Re-read instead of re-ask: yes.** The pre-fix shellper appends every byte to its replay before
`broadcast()` (only broadcast drops), and on HELLO writes the replay with a plain `socket.write`.
A HELLO as a `'terminal'` client (the type `afx attach` uses) opens a second connection that the
shellper never takes for Tower's, so Tower's own connection stays, and HELLO is all that is sent.
Proven by running the pre-fix shellper's own code from git on synthetic output: Tower's backed-up
connection got 69,632 of 1,200,036 bytes and no input row; the second connection's replay ended
exactly as the redraw did. New in the evidence: in the latest case the gate's first read, before
any ask, already had no composer. The copy seeded whole from the replay at a Tower restart had been
cut by the app's own large draw seconds later, so asks are not the only thing that cuts it.

So for a session whose process says it does not report gaps, the gate no longer asks the app to
redraw. It reads the replay over a second connection and rebuilds its copy from it, as an adoption
does. It runs only when the gate reads no composer, after 1.5 s without output, and only if the app
has drawn since the last re-read; a replay read while the app drew is not used. Measured cost per
re-read: an agy-sized replay is about 1 MB, read and parsed in about 25 ms; the 10,000-line cap is
about 1.7 MB in about 35 ms; the 8 MiB cap, the most a replay can be, in about 115 ms. The test
runs against a frozen copy of the pre-fix shellper code kept under the terminal tests' fixtures,
because a shallow CI checkout cannot reach the old commit.

**"No input box seen is not busy": split out as #2259.** The design went to the architect:
deliver on the app's own lifecycle report of idle, plus quiet output, nobody at the line, no
recognised dialog, and the asks or re-read spent. The gap it cannot close yet is the dialogs no
harness reports (account and limit notices, pickers, rating prompts that take digit keys), which
a wrong copy can hide. #2259 starts after this PR merges, since it changes the same code.

Also built, as the smaller half:
- an architect's mail held on a screen Tower cannot verify is noticed to the workspace's front
  door, once per episode, through the gate, never for a person typing and never to itself;
- a hold that lasts on an old session process is worded as that on every surface (owner notice,
  LIVENESS, the sender's warning, `afx inbox`, `afx status`): Tower rebuilds the copy from the
  replay, and only if that copy too shows no input box is a new session process the remedy;
- `afx machine` names, under each workspace, the agents still on such a process (a read-only
  list for planning restarts). Not `/health`: that route is served without Tower's key, and agent
  names do not belong there;
- the gate's no-composer log lines give the terminal log's length at the read.

The old-process check is strict: only a process that said so on WELCOME counts as old, never a
client that carries no such field. One existing test pinned "never a notice about an architect";
it now pins the new rule.

## 2026-12-14 PR review

PR #2264. CMAP: codex REQUEST_CHANGES, claude APPROVE.

**Codex found a real gap, now fixed.** The re-read judged "the app drew during the read" only by
Tower's own connection. An old process drops output to that connection while it is backed up, so
a draw just after the replay was taken could be invisible to Tower, and the gate would have
installed a stale replay with an input box the app no longer shows. The pre-fix process registers
a new connection before it writes that connection's replay, in the same tick, so every DATA frame
on the second connection is output written after the replay was taken, and the first one arrives
even if that connection backs up. `readReplay` now listens there for 250 ms after the replay, and
any byte there (or on Tower's own connection) means the replay is not used. A new test on the
pre-fix code keeps Tower's connection backed up while the app draws a panel just after the replay
is taken: it fails without the listen (the stale input box went in) and passes with it.

Why quiet on Tower's connection is still sound evidence for an old process: the write that finds
the socket full is itself sent, and the drop ends at 'drain', once Tower has read what was queued.
So output Tower never got is older than the last byte it did get, and a new drop always starts
with a byte that arrives.

Codex also asked for `Fixes #1897`; kept "Part of #1897", the architect's decision.

From claude's notes:
- fixed: two comments that said the gate's screen copy and its change token always move together
  (the re-read moves the copy alone; safe because the caller classifies again at once);
- fixed: a session whose connection to its process is down is not re-read;
- in the PR: the live conversation card's turn mark is dropped by a re-read, as by any seed;
- in the PR, not changed: no cooldown between re-reads (bounded to about one per 3 s while the
  screen keeps changing; a cooldown would delay delivery after a person closes a panel);
- left for the architect: for old processes the redraw request is now unreachable. A request
  followed by a re-read would be safe, since the replay holds the whole answer; it may matter for
  Claude Code's November shape (#2259).

The first full test run failed four `doctor.test.ts` tests at their 5 s limit while the machine
was busy; the file passed alone and the full run passed on the retry. Named in the PR as flaky.

## 2026-12-14 PR review, round 2

Claude APPROVE. Codex REQUEST_CHANGES: the app draws just after the 250 ms listen while Tower's
connection is still backed up, so the stale replay would go in. I believe that state cannot arise
on the pre-fix process: it marks a connection backed up only after a write that was itself queued
(and so delivered), and clears the mark at 'drain', which comes before Tower reads the last of the
queue. After 1.5 s of quiet the connection is not backed up, and a new drop starts with a frame
that reaches Tower and moves the byte count. A new test pins that on the pre-fix code, backing the
connection up the way a real one does (a write that reports the socket full); the earlier test
forces the mark and models only the window the second connection covers. The answer went to
codex for a third round. While writing it I nearly claimed delivery re-checks the whole-screen
byte count before writing; since #1664 it checks the input box's fingerprint. Checked and
corrected before sending.

From claude's notes, fixed: the in-flight mark now holds until the rebuilt copy is parsed, so two
passes never overlap; tests for the session moving to another process mid-read and for a second
pass during a re-read; `readReplay`'s comment now says a missing replay comes back empty, not as
an error; the old-session-process words no longer claim a rebuild happened on that very pass. In
the PR: a re-read's listen is paid inside the drainer's serial pass, once per change of screen.

## 2026-12-14 gate and merge

Codex round 3: it accepted the answer on the round-2 race ("adequately answered"); its remaining
REQUEST_CHANGES was "Part of #1897" instead of "Fixes", which is the architect's decision, and CI
links on an older head, since updated. Claude APPROVE in both rounds. CI green on the reviewed
head: every PR check, the Windows suites and dashboard-e2e.

The architect's decisions: a redraw request followed by a re-read, for old session processes,
goes to #2259 (this PR leaves the request unreachable for them); the `afx machine` list stays
here, as asked for; "Part of #1897" stays and #1897 stays open after the merge.

A trial merge with main was clean and shared no file, so the head was left as it was. PR 2266
also changes `commands/inbox.ts` and `commands/send.ts`; this PR merges first, so 2266 merges
main before its own merge.

The owner approved the pr gate (relayed by the architect).
