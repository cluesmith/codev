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
