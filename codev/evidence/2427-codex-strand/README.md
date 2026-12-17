# Issue #2427: a real codex and the messages Tower writes to it

Harness: `packages/codev/scripts/bugfix-2427-codex-strand-harness.mts`. It writes each frame with
Tower's own write edge (`submitMessagePaced`) and reads codex's input box with the render gate's own
reader. There is no Tower, no shellper and no mailbox. Each run folder holds `summary.md` and
`results.json`: counts and per-trial shapes only, with no screen text. The raw byte logs stayed
outside the repository.

Run on 2026-12-16 against **codex-cli 0.177.4**. The owner agreed to the run and set its limits:
three scenarios, a scratch folder, no login or config change, and nothing read in codex's own folder.

| run | what it tried | result |
|---|---|---|
| `short-plain-stopped-…` | (i) before the fix | **stopped at start**: codex opened on its update question. No key was sent, codex was ended, and no trial ran. Later runs pass `-c check_for_update_on_startup=false`, a per-run override that changes no config. |
| `short-plain-…` | (i) idle codex. A short frame (211 B, 3 lines), written as Tower wrote it before this fix: plain text, then Enter 50 ms later. 10 trials. | **0 of 10 left the input line** after Tower's Enter. All 10 were still there 3 s later. A person's Enter, sent later, submitted each one. |
| `esc-tower-…` | (ii) a turn running. A long frame (545 B) plus Enter mid-turn, then Esc as a person would press it. 5 trials, a fresh codex each. | 5 of 5 left the line after the Enter. **0 of 5 came back** after the Esc: codex showed "Model interrupted to submit steer instructions" and ran each frame as the next turn. |
| `turn-end-tower-…` | (iii) a short turn ending. A long frame (550 B) plus Enter written 0, 150, 300, 450 and 600 ms after the turn's last line appeared, and the turn ends normally. 5 trials, a fresh codex each. | 5 of 5 left the line. **0 of 5 came back**, and each shows in the transcript as a submitted message. Only trial 1 (0 ms) was written while the turn was still running; at 150 ms and later it had already ended. |
| `short-tower-…` | (i) again, on **the fix**: the same short frame (187 B, 3 lines) as a bracketed paste, then Enter 80 ms later. 10 trials. | **10 of 10 left the line**, submitted, with no key from a person. |

## What it shows

- **The short-frame cause is confirmed.** codex treats plain text that arrives fast as a paste, and
  an Enter within 120 ms of it becomes a newline, not a submit. Tower's Enter at 50 ms fell inside
  that window every time. A bracketed paste ends the window, and its Enter then submits.
- **A put-back was not seen.** Neither an Esc mid-turn nor a turn ending as the frame arrived put a
  frame back on the line on 0.177.4. In the field case the frame was left on the line, so the
  short-frame cause explains it. The delivery path still names a frame found on the line
  (`tower-frame`), whatever left it there, because the delivery path cannot know how it got there.

## The second field case is unexplained

The issue's second agent had three messages delivered within 45 seconds, went on working, and was
held `busy:user-text` 15 minutes later, with the header of one of the three (not the last) on its
line. That case is **unexplained**. Nothing here reproduces it, and none of these runs is evidence
for or against either Codex-side explanation, both untested:

- a steer still pending when a turn ends, put back on the input line instead of submitted;
- a steer codex rejected, restored to the input line with its text (this would fit the one warning
  that agent showed).

What rules out Tower writing onto a line that already held a frame: every write needs a clean
verdict in the same pass, and a clean verdict needs every cell after the marker to be empty, dim or
the marker. The byte captures of these real-codex runs (kept outside the repository; not the field
agents' screens, which were not read) were replayed through the gate's own screen copy in 16 to 24
byte cuts: 10 short frames left on the line, and 10 frames in the box mid-turn and as a turn ended.
That gave about 4,000 readings with a frame in the box. All of them read `user-text`, and none read
clean. The one clean reading came inside a single torn redraw of about 128 bytes, while a submitted
frame was moving into the transcript. A write cannot happen there: the composer must also hold
still between two passes, and the in-lock recheck must match.

If it happens again, this PR still says so, whatever the cause. The message is reported
`unverified` (`not-submitted`) when the frame is seen on the line after its Enter, or when it is
found back there later. When the line starts with the frame's header, the next message is held as
`tower-frame`, not `user-text`, and its owner is told at once what to do. Tower sends no key to that
line. Two shapes still read `user-text`: a long frame codex shows as a `[Pasted Content N chars]`
placard, and a frame whose header has scrolled out of a tall input box. In both, the frame itself is
still reported `not-submitted` at its own delivery.

## The first full run was not confined; the harness now is

The `short-plain-…` run handed codex the builder session's environment, its PATH (with `afx` on it)
and `--dangerously-bypass-approvals-and-sandbox`. Each trial frame was a real Tower frame asking for
a reply, so codex answered each one by running `afx send` itself, under the builder's identity: ten
messages, and no other command. The harness now refuses to start codex unless all of these hold:

- the environment is an allow-list, with no codev, Tower or agent names;
- the PATH holds only `node` and `codex`, then the system folders, so no codev command is on it;
- no repository or project file is in the folder or any folder above it;
- codex runs `--sandbox read-only --ask-for-approval never`;
- the frame is not a message: no sender, nothing to answer, no reply line.

The three confined runs ran no command at all.
