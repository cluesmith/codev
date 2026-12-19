# Measurements of Codex's input box (Spec 2414)

Runs on 2026-12-18 for `codev/specs/2414-conversation-view-for-codex-ag.md`, before anything was built,
on the architect's word (on the owner's ruling) to launch Codex for measuring only. Every run used the
person's own Codex **0.177.4** as it was signed in, `--model gpt-6-luna` with low reasoning effort on
its command line, and a terminal of 120 by 40 unless a step says otherwise. In all, Codex ran for about
2.9 minutes, over 14 short model turns.

## Method

`measure.mts` drives Codex under node-pty, the way Tower does, and mirrors its screen with codev's own
`SessionScreen` and render-gate classifier (`classifyBuffer`, `readInputBox` with `CODEX_PROFILE`). It
writes a line the way the message writer writes one for Codex (`framePieces(text, BRACKETED_PASTE)`,
then Enter `PASTE_ENTER_DELAY_MS` later) and types the "person's" keys one at a time.

Confinement, checked before each launch (`--check-only` runs the checks alone):

- a scratch folder of its own in the OS temp folder, removed at the end; nothing in a repository;
- an environment of named variables only (no codev command, no Tower or agent identity), `PATH` the
  system folders and a folder holding only `node` and `codex`;
- `--no-daemon`, `--sandbox read-only`, never a bypass flag; the update check off for the run;
- Codex's own `notify` pointed at a script in the scratch folder, to learn each session's id;
- a stop rule: any screen that offers an update, a sign-in or a trust question, or shows a usage or
  account notice, ends the run with no key sent. It ended run 2 (below).
- only the records of its own sessions were copied, by their ids (or, for the last session, the one
  record whose file name says it started within 10 s of that session's start).

`scrub.mts` turns the local output into `results/`: the per-user part of the temp folder's path, the
user name in a home path and every UUID are written over at the same length (by replaying the output,
so the fragments Codex redraws are caught too), the frames of Codex's `@` popup (which lists the
account's other sessions and their folders) are left out, and the records keep only each event's kind
and time and the texts this experiment wrote. It refuses to write anything it can still find scrubbed
material in.

## Runs

| Run | Sessions | What happened |
|---|---|---|
| 1 | none | Failed before launch: the process census overflowed `ps`'s buffer. Fixed. |
| 2 | box (part) | Stopped after 20 s with no key sent: `/status` (asked for the session id) opened a panel of account details, which the stop rule matched. The id now comes from `notify`. |
| 3 | box, turn, approval | 80 s, clean. The box session's `notify` id named no record; the record was found by its time and checked to be this run's. |
| 4 | edges | 14 s, no model turn. |
| 5 | extra | 19 s, two turns. |
| 6 | images | 6 s, no model turn. |
| 7 | early | 14 s, two turns, each stopped at once. |
| 8 | slash-1 | 12 s, no model turn. Stopped by its own rule: after an unknown command the box could not be emptied with Ctrl+U or Backspace (the cursor was at the text's start). |
| 9 | slash-2 | 11 s, no model turn: the keys that empty it, and `/new`. |

Nothing was left running: each run ended its Codex with one SIGTERM and counted Codex processes before
and after; two others seen after run 3 belonged to a consultation running elsewhere on the machine, not to this run.

## Results

`results/screens.json`: every snapshot (rows, cursor, dim cells, the gate's verdict and box). 
`results/raw-<session>.jsonl.gz`: both directions, timed, with the script's marks; replaying the output
into a 120x40 terminal gives every snapshot back (220 of 223; the other three are the two cut popup
frames and one taken while the mirror lagged a resize). `results/records.json`: each session's record
as a timeline.

### The box

| Step | Screen (box row, footer) | Gate |
|---|---|---|
| Idle | `› Ask Codex to do anything` (dim) · `? for shortcuts` | clean |
| `hello wor` typed | `› hello wor` · `tab to queue message` while working | user-text |
| Esc on that, idle | unchanged; the text stays | user-text |
| Two pasted rows | `› first row of a draft` / `  second row of a draft` | user-text |
| A 1,000-character paste | the text, wrapped | user-text |
| A 1,001-character paste | `› [Pasted Content 1001 chars]` | user-text |
| An image's path, pasted | `› [Image #1]` within 2 ms, for a PNG, a JPEG, a GIF and a WebP alike | user-text |
| `/` | the box shows `/`; the command list opens above the box's top rule, its selected row also starting `›` | user-text |
| `look at @READ` pasted | a popup above the box: `enter/tab insert · esc close` | user-text |
| `…@READ ` (one space after) pasted | no popup | user-text |
| `/st` pasted | the command list, filtered (`/status`, `/statusline`, `/stop`), the first selected | user-text |
| `/arch-init` pasted (no such command) | no popup | user-text |
| `/arch-init` pasted, then Enter | `• Unrecognized command '/arch-init'. Type "/" for a list of supported commands.` above; the box keeps `/arch-init`, the cursor at its start | user-text |
| `/new` pasted, then Enter | a new conversation: Codex's logo drawn, the box empty | clean |
| Approval dialog | `Would you like to run the following command?` … `› 1. Yes, proceed (y)` … `3. No, and tell Codex what to do differently (esc)` · `Press enter to confirm or esc to cancel`; cursor hidden | no-region-end |

Emptying: one Ctrl+U empties a row, a placeholder or an image; on two rows it took three presses (row
2, the line break, row 1). Clear it's keys as Tower presses them for Claude Code (Ctrl+U, then
Backspace and Ctrl+U for each further row drawn) emptied three typed rows and one line wrapped over
three rows. Ctrl+U and Backspace on an empty box changed nothing. With the cursor at the text's start (after an
unknown command), four Ctrl+U and forty Backspace changed nothing either; Ctrl+E then Ctrl+U, Ctrl+K,
and End then Ctrl+U each emptied it.

### Lines

| Line | Written | Screen | Record |
|---|---|---|---|
| One row | paste, Enter 80 ms later | box empty 2 ms after Enter; `• Working (0s • esc to interrupt)` 11–194 ms after | the text, as sent |
| Three rows | the same | the same | the text with its line breaks |
| 1,659 bytes, six rows | the same | `[Pasted Content 1659 chars]`, then sent | the whole text, not the placeholder |
| Image, then text | two pastes, Enter | `[Image #1] Reply with…` | `local_image` (a copy Codex makes of the file) and `[Image #1] Reply with…` |
| `…@READ ` | paste, Enter | sent | the text without its last space |
| Right after Esc at an idle box | paste, Enter | sent | the text, as sent |

Every line written this way and not stopped was recorded: 12 of 12 with Enter, and the one queued with
Tab ran next. (Issue #2427 measured why typed text is not: Codex
takes fast typed text followed by Enter as a paste, and the Enter as a new line.)

### During a turn

| Key | Screen | Record |
|---|---|---|
| Enter on a line (steer) | box empty 1 ms after; the line echoed above the box ~400 ms after | a user message inside the running turn, which then ended |
| Tab on a line (queue) | `• Queued follow-up inputs` / `↳ <line>` / `⇧← edit last queued message` 3 ms after | the line as the next turn, 8 ms after the running one ended |
| Esc, box empty | `■ Conversation interrupted - use /feedback if something went wrong` 34 ms after | `turn_aborted`, reason `interrupted` |
| Esc, `half typ` in the box | the same 34 ms after; the text stays in the box | `turn_aborted`, reason `interrupted` |
| Esc 134 ms after Enter (as `Working` showed) and 31 ms after Enter | the prompt echoed above `■ Conversation interrupted`; the box empty: the prompt is not put back | `task_started`, then `turn_aborted` (`interrupted`) 220–360 ms later, and **no user message**. Codex recorded each prompt 210–280 ms into a turn, 400–550 ms into a session's first |
| Esc at an idle box | footer `esc again to edit previous message` ~23 ms after (none before any turn) | nothing |

While a turn runs the footer says `esc to interrupt`, with or without text in the box; the `Working`
row above the box goes once the reply starts to stream. For a few milliseconds around a queued line
the footer may lack it.

### How Codex draws

Every printable byte Codex wrote (all nine sessions: 1,728 frames, 588 of them drawing) was inside a
synchronized-output frame (`ESC[?2026h` … `ESC[?2026l`) with the cursor hidden; each frame that
draws shows the cursor again at its end, except the approval dialog's, which leaves it hidden. Outside
frames Codex wrote only its start-up terminal queries and window titles. A piece of output often ends
inside a frame (14–36% of the pieces, by session).

After a resize to 40 columns, Codex's next frame came 2.0 s later; a paste written 1.2 s after the
resize was not in that frame, which drew the box empty, but in the next one, 2 ms later. (First read off
the screens as "drawn only with that frame"; corrected when the implementation replayed the capture cut at
every byte, Spec 2414 M5 and R4.4.)
