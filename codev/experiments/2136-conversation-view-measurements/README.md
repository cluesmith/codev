# Measurements for the conversation view (Spec 2136)

Four runs on scratch Towers, 2026-12-08, for `codev/specs/2136-a-conversation-view-for-agent-.md`:
runs 1–2 answer issue item 2 (a long reply on a large model); runs 3–4 answer the architect's
requests on the live card's source and on asks held by a hook (Esc mid-hold, the terminal answering
during a hold). Every run used the person's own unmodified Claude Code 2.1.340, the model fixed by
`--model` on its command line, and touched neither the live Tower nor `~/.agent-farm`.

## Runs 1–2: a long reply on a large model (issue item 2)

Experiment 2122 measured how late Claude Code's session record is behind its terminal only for short
replies on the smallest model. The owner's open question: how long does a person wait for a **long**
reply on a **large** model if the page draws only from the record?

### Method

- `scratch-tower.sh`: a scratch Tower on port 14336 with its own HOME, state directory, shellper socket
  directory and run folder (`/tmp/c2136-14336`, short because a shellper socket path must stay under
  104 bytes). Tower is the installed package's `tower-server.js`, the build the live Tower runs. The
  live Tower (port 4100) and `~/.agent-farm` were not touched.
- Claude Code 2.1.340, the person's own unmodified binary and sign-in, `--model opus` on its command
  line (never `/model`), `--setting-sources project,local`, thinking on (`alwaysThinkingEnabled` in the
  scratch workspace), auto-updater off. Hooks: only Tower's lifecycle reporter, which Tower injects with
  `--settings` from the scratch state directory. `~/.claude/settings.json`'s `model` key read the same
  before and after.
- `probe-long.mjs`: types each prompt into the architect's terminal over Tower's websocket, rebuilds the
  screen in `@xterm/headless` (110×40), snapshots it every 100 ms while output arrives, and tails the
  session record every 25 ms. For each assistant text block it finds the first snapshot holding each
  needle from the block (run 1: start, middle, end; run 2: also each tenth; markdown markers removed)
  and compares them with the moment the record's line holding the block was read.
- Four turns, all on `claude-opus-5-5`: three in run 1 (prose ~1,200 words; a Read then ~800 words of
  markdown; prose ~2,500 words), one in run 2 (prose ~1,500 words), with masked screen dumps every ~2 s.
- **A fault in the first run:** the probe's start needle was taken from the end of the text, so its
  start-of-text figures equalled its end figures. They were dropped from `results/`; the script here is
  fixed. Start of text for run 2 comes from the screen dumps; for run 1, the middle-of-text figure gives
  a measured lower bound.

### Results (`results/long-reply-timing.json`, metrics only)

| Turn | Reply | Thinking | Text on screen | Middle of text on screen | Record has the block | Record behind first text |
|---|---|---|---|---|---|---|
| 1 | 1,299 words, prose | 0.3 s | (not measured) | 14.0 s after Enter | 26.4 s after Enter | **≥ 12.4 s** (behind the middle) |
| 2 | Read, then 955 words of markdown | 7.3 s | (not measured) | 10.9 s | 20.6 s | **≥ 9.6 s** |
| 3 | 3,728 words, prose | 8.7 s | (not measured) | 46.5 s | 81.7 s | **≥ 35.3 s** |
| 4 | 1,976 words, prose | 2.0 s | 2.0–4.3 s after Enter | 21.5 s | 39.7 s | **≈ 35.4–37.6 s** |

- In turn 4 the tenths of the text reached the screen 7.0, 10.8, 14.1, 17.9, 21.5, 25.2, 28.8, 32.7 and
  36.2 s after Enter: steady streaming at about 55–60 words a second.
- The record got each block **27–88 ms after the terminal painted its last words**: the record is late
  by almost exactly the time the block took to stream.
- The thinking block (recorded with **empty text**, plus `thinkingDurationMs`) arrived in the same
  read as the text: **nothing of the turn's reply is in the record until its message completes**. A
  tool call is its own message and arrives early (turn 2's Read: 1.3 s after Enter).
- On screen while it streams, the reply is drawn in full and scrolls as a terminal does; the status
  line reads, for example, `· Infusing… (4s · ↓ 380 tokens · thought for 2s)`, and during thinking
  `(2s · ↓ 45 tokens · thinking)`. No full-screen clears were seen (`screenClears: 0`).
- The record held 17 entry types in these four turns, of which only `user`, `assistant` and `system`
  carry conversation; the rest (`api-request*`, `data-flow-records`, `session-owner`, `atis-latch`,
  `attachment`, `mode`, `permission-mode`, `ai-title`, `last-prompt`, `tools-used`,
  `file-history-snapshot`) are why the page gets an allowlist.

## Run 3: the screen mirror during a long reply, the queue, and asks held by a hook (Haiku)

`scratch-tower.sh start --port 14337 --model haiku --hold-hook hold-hook.cjs`, then `probe-hold.mjs`.
The scratch workspace's own `.claude/settings.json` (never the person's) adds a blocking
`hold-hook.cjs` on `PermissionRequest` (all tools) and `PreToolUse` (AskUserQuestion), timeout 600 s.
The hook holds for the milliseconds in the workspace's `.hold-ms`, then returns **no decision**, and
logs what happens to it (start, signals, parent gone, exit). Four turns:

- **A. A long reply (1,074 words), a line queued mid-turn, then Up and Ctrl+U.** Raw PTY frames were
  replayed offline (`analyze-scrollback.mjs`) into a 110×40 emulator with 1,000 rows of scrollback,
  like Tower's screen mirror, every 250 ms (47 checkpoints):
  - Claude Code draws on the **normal screen**; the reply scrolls into scrollback and stays there
    **once and contiguous** (no checkpoint held any part twice; its start was never missing once
    later text had appeared).
  - Every reply row is indented two spaces under its `⏺` bullet; the first row below the reply was
    always one of: the spinner line (`✻ Bunning… (4s · ↓ 496 tokens…)`), the composer's rule
    (`────`), or the turn-end line (`✻ Cooked for 15s · done …`).
  - The queued line was drawn as `❯ <line>` with `⎿ Queued · ctrl+x ctrl+s to send now` above the
    spinner. The record wrote `queue-operation` **enqueue** (with the text); **Up** pulled it back into
    Claude Code's input box and wrote **popAll** (with the text); Ctrl+U then cleared the box and wrote
    nothing. So the kinds seen are enqueue, dequeue (run 2122) and popAll.
- **B. A Bash permission held 120 s, Esc at the terminal 4 s in.** During the hold the terminal
  **already showed Claude Code's own permission dialog** (`Do you want to proceed?` with Yes / Yes,
  and don't ask again / Yes, and switch to auto mode / No). Esc cancelled it; Claude Code sent the
  hook **SIGTERM 86 ms after the Esc**; the record got the Bash call with an error result ("The user
  doesn't want to proceed with this tool use…") and `[Request interrupted by user for tool use]`.
- **C. A question held 6 s at PreToolUse.** The terminal showed **no dialog**, only
  `(running PreToolUse hooks… 1/2 · 4s …)` in the spinner line. On release (no decision) the same
  question arrived **again on PermissionRequest** and was held 6 s more; during that second hold the
  terminal **showed the question dialog**, the probe answered it there (Enter on Yes) 2.5 s into the
  hold, the record took the answer at once, and Claude Code carried on without waiting for the hook,
  which ran to its own end and was not killed.
- **D. A Bash permission held 6 s, released with no decision.** The dialog (already up) was answered
  at the terminal; the command ran.

## Run 4: the terminal and a hook both answering; a hook answering a question (Haiku)

`probe-hold4.mjs`, same scratch Tower; `hold-hook.cjs` may now print a decision (`.hold-decision`)
and passes PreToolUse straight through (`.hold-pre-ms` = 0).

- **E. Bash permission held 8 s; the terminal answers Yes at 1.5 s; the hook then prints `deny`.**
  The command ran at once (result in the record 0.17 s after the Enter); the hook's `deny`, 6.5 s
  later, was **ignored**. The first answer wins.
- **F. A question held 4 s at PermissionRequest only; the hook answers "No"** with
  `{"behavior":"allow","updatedInput":{…questions, "answers":{"<question>":"No"}}}`. The terminal showed
  the question dialog during the hold; the hook's answer was taken (record: `Your questions have been
  answered: …="No"`; terminal: `Allowed by PermissionRequest hook`), and the dialog went away.

`results/held-asks.json` holds runs 3–4's timings, the hook's own log, and the record's entry kinds.

## Left on this machine (the owner's to remove)

Claude Code wrote, in its own normal use: the session records under
`~/.claude/projects/-private-tmp-c2136-14336-ws/` and `~/.claude/projects/-private-tmp-c2136-14337-ws/`
(a session file and a `memory/` folder each), and the folder trust for `/private/tmp/c2136-14336/ws`
and `/private/tmp/c2136-14337/ws` in its own settings. Both run folders were removed
(`scratch-tower.sh stop --clean`, after every process had exited); the raw PTY captures and screen
dumps, which hold the start screen, were deleted after analysis.
