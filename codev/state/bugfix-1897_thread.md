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
