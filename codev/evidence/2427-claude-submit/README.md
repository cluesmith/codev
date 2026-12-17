# Issue #2427: the after-Enter check on a real Claude Code

The after-Enter check (`confirmSubmittedOnScreen`) runs after every delivery with an Enter, for
every app, and Claude Code is nearly every agent. If it answered `false` for a Claude delivery that
did submit, every message would be reported `not-submitted`. This run shows it answering `true` on a
real Claude Code, for the four cases asked: an idle Claude with a short frame and with a long one, a
Claude in the middle of a turn (it queues the frame), and a full redraw landing at Tower's Enter.

Driven by `packages/codev/scripts/bugfix-2427-claude-submit-harness.mts`: a real Claude Code
(2.1.351, `--model haiku`) under node-pty, each delivery through the production `deliverAgentMail`
with `makeDeliveryPorts`' own ports, over a scratch mailbox. No Tower. Its confinement is part of the
harness and is described there: no tools, safe mode, an allow-listed environment, a new empty folder
in no repository. The architect allowed the one question it answers: Claude Code's folder-trust
question, for the folder the harness had just created.

## Result (`2026-12-17T07-30-55-658Z/`)

| row | trials | check said submitted | Claude took it |
|---|---|---|---|
| 1 idle, short frame (plain write) | 5 | 5 | 5 |
| 2 idle, long frame (bracketed paste) | 5 | 5 | 5 |
| 3 mid-turn, short and long (queued) | 10 | 10 | 10 |
| 4 a redraw at the Enter, or 150 ms after it | 6 | 6 | 6 |

"Claude took it" is judged apart from the check. Once Claude is idle again, its input box is empty,
its last rows hold neither the frame's token nor a paste placard, and Claude went on with the frame.

- In row 3, a turn was running at every write, and Claude showed every frame as queued. The queued
  text left the region the check reads within its first reads.
- Claude showed its paste placard for the long frames. The `before` rows return before Claude acts
  on the Enter, and they saw the placard on 5 of 5 long frames. In rows 2 and 3 the check had
  already seen it leave, so the harness, which watches after the delivery returns, saw none.

## What it costs a sender

What `afx send` waits for is the delivery pass that writes the frame.

| | before this issue (no check) | now |
|---|---|---|
| idle, short frame | 52 ms (median, n 5) | 155 ms |
| idle, long frame | 95 ms | 199 ms |

The check itself took 101 to 105 ms in all 26 deliveries: two reads 50 ms apart that both find the
frame gone. It waits longer, up to 1.2 s, only when the frame stays on the line.

## Not covered

- One Claude Code version, at one size.
- No status line of the user's own: safe mode turns those off. Claude's own working line, which
  changes under the box several times a second during a turn, was there in row 3.
