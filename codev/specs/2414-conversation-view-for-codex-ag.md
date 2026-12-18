# Specification: Conversation view for Codex agents, type and send from the page

Issue #2414. Follows Spec 2410, which gave Codex agents the conversation view for reading, with typing and
approvals left in the terminal (2410 R1.2, R7.4). Built on Spec 2141's line path (Claude Code's box,
Stop, Press Enter, Clear it), Issue #2260's drafts and Spec 2337's images, through 2410's harness seam.

Everything below that says what Codex does was measured on the person's own Codex 0.177.4 before this
spec was written, on the architect's word (on the owner's ruling) to launch Codex for measuring only. The
captures, the scripts and how they were confined are in `codev/experiments/2414-codex-input-measurements/`
(README, `results/`). Tests replay those captures; no test launches Codex.

## Problem Statement

A Codex architect or builder can be read in the conversation view, but nothing can be sent to it from
there. In its box's place the view says "Codex takes typing in its terminal." To type a line, stop a turn
or look at what Codex holds in its box, the person opens the terminal; on a phone that means a terminal
keyboard for a sentence. A Claude Code agent has all of that in the view. The owner wants the view to work
for Codex as it does for Claude Code (ruling of 2026-12-18).

## Current State

- **The page.** `CONVERSATION_HARNESSES` (types package) gives Codex `input: false, asks: 'terminal',
  live: false`. With `input` false the tab lends no terminal connection to the view (`AgentPane.tsx`), and
  the view draws `terminalTypingText` ("Codex takes typing in its terminal.") with Open terminal in the
  box's place (2410 R7.4). Every notice of the box, the drafts and the sent lines names Claude Code in
  its words (`input/notices.ts`, `drafts.ts`, `pending.ts`, `attachments.ts`, `InputBox.tsx`).
- **Tower.** The line channel on the terminal's connection (`line-channel.ts`) takes a line or a key only
  for a terminal whose agent is Claude Code (`isClaudeCodeTerminal`), and refuses any other with "its
  terminal is not a Claude Code agent". Every reading of the box (`composer.ts`: `readBox`,
  `readAboveBox`) uses Claude Code's screen profile; a line is typed in pieces unless `lineIsPasted`
  (`deliver-line.ts`); the stopped line's hand-back and the interrupt watch read Claude Code's screen.
- **The seam.** `HarnessDefinition` (2410 R2) carries a harness's record and reporter facts; Codex's
  sets `interruptWatch: false` and serves architects and builders only (a Codex Machine Manager is not
  served). Codex's reporter (2410 R4) reports `UserPromptSubmit`, `PermissionRequest`, `Stop` and
  `Interrupt`, so the page knows when a Codex agent is working, waiting on an approval, or stopped.
- **What is known of Codex's screen.** The render gate's `CODEX_PROFILE` already reads Codex's box for
  the mailbox. Issue #2427 measured how Codex takes written text: fast typed text followed by Enter is
  taken as a paste and the Enter as a new line (0 of 10 sent), a bracketed paste and Enter 80 ms later is
  taken (10 of 10). That is how the message writer writes to Codex today.

## The measurements (captured data)

Codex 0.177.4, `--model gpt-6-luna` with low reasoning effort, a 120x40 terminal unless said, seven
sessions, about 2.6 minutes of Codex and 14 short turns. Lines were written as the message writer writes
them for Codex (`framePieces(text, BRACKETED_PASTE)`, Enter `PASTE_ENTER_DELAY_MS` = 80 ms later); a
"person's" keys were typed one at a time. Times are from the key's write to the first frame that shows
the change. The figures below are read off `results/screens.json`, `results/raw-*.jsonl.gz` and
`results/records.json`.

### M1. The box, as drawn

```
────────────────────────────────────────────────────────────────────────── (top rule)
› Ask Codex to do anything                                   (empty: the placeholder drawn dim)
────────────────────────────────────────────────────────────────────────── (bottom rule)
  GPT-6-Luna low · <folder> · <conversation title>           (status line)
  ? for shortcuts                                            (footer)
```

| Box holds | Box rows as drawn | Gate (`CODEX_PROFILE`) |
|---|---|---|
| nothing | `› Ask Codex to do anything` (dim) | clean |
| `hello wor`, typed | `› hello wor` | user-text |
| two pasted rows | `› first row of a draft` / `  second row of a draft` | user-text |
| a 1,000-character paste | the text, wrapped, continuation rows indented two spaces | user-text |
| a 1,001-character paste | `› [Pasted Content 1001 chars]` | user-text |
| an image's path, pasted | `› [Image #1]`, 2 ms after; a PNG, JPEG, GIF and WebP alike | user-text |
| `/` | `› /`, and Codex's command list above the top rule, its selected row also starting `›` | user-text |
| `look at @READ`, pasted | the text, and a popup above the top rule ending `enter/tab insert · esc close` | user-text |
| `…@READ ` (a space after the word) | the text, no popup | user-text |

An approval (asked with `--ask-for-approval on-request`, never answered):

```
  Would you like to run the following command?
  Environment: local
  Reason: Do you want to allow creating approval-probe.txt in the current folder?
  $ touch approval-probe.txt
› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with `touch approval-probe.txt` (p)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel
```

No box is drawn while it shows; the cursor stays hidden; the gate reads `no-region-end`.

### M2. Emptying the box

One Ctrl+U empties a row, a paste placeholder or an image placeholder. Two rows took three presses (the
second row, the line break, the first). Clear it's keys as Tower presses them for Claude Code (Ctrl+U,
then Backspace and Ctrl+U for each further row drawn) emptied three pasted rows and one line Codex had
wrapped over three rows. Ctrl+U and Backspace on an empty box changed nothing.

### M3. Lines

| Line | Screen | Record |
|---|---|---|
| one row | box empty 2 ms after Enter; `• Working (0s • esc to interrupt)` above the box and `esc to interrupt` in the footer 11–194 ms after | the text |
| three rows | the same | the text with its line breaks |
| 1,659 bytes over six rows | `[Pasted Content 1659 chars]` in the box, then sent | the whole text, not the placeholder |
| an image, then text | `[Image #1] Reply with…` | a `local_image` (Codex's own copy of the file), and `[Image #1] Reply with…` |
| `…@READ ` | sent | the text, its last space trimmed |
| right after Esc at an idle box | sent | the text |

All 12 lines written this way with Enter and not stopped were recorded.

### M4. While a turn runs

| Key | Screen | Record |
|---|---|---|
| Enter on a line (Codex's "steer") | box empty 1 ms after; the line echoed above the box | a user message inside the running turn |
| Tab on a line (Codex's "queue") | `• Queued follow-up inputs` / `↳ <line>` / `⇧← edit last queued message`, 3 ms after | the line as the next turn, 8 ms after the running one ended |
| Esc, box empty | `■ Conversation interrupted - use /feedback if something went wrong`, 34 ms after | `turn_aborted`, `interrupted` |
| Esc, `half typ` in the box | the same, 34 ms after; the text stays in the box | `turn_aborted`, `interrupted` |
| Esc 134 ms and 31 ms after Enter | the prompt echoed above `■ Conversation interrupted`; the box empty | `task_started`, `turn_aborted` 220–360 ms later, **no user message** |
| Esc at an idle box | footer `esc again to edit previous message` (none before the first turn) | nothing |

While a turn runs the footer says `esc to interrupt`, whether the box is empty or holds text
(`tab to queue message · esc to interrupt`). The `Working` row goes once the reply streams, and for a few
milliseconds around a queued line the footer lacked `esc to interrupt`. Codex recorded each prompt 210–280
ms into its turn (400–550 ms into a session's first turn); a turn stopped before that leaves no trace of
its prompt in the record, and Codex does not put the prompt back into its box.

### M5. How Codex draws

Every printable byte Codex wrote in all seven sessions (1,539 synchronized-output frames, 563 of them
drawing) was inside a frame (`ESC[?2026h` … `ESC[?2026l`) with the cursor hidden, and each frame that
drew showed the cursor again at its end, except the approval dialog's, which leaves it hidden. Outside
frames Codex wrote only its start-up terminal queries and window titles. 14–36% of the pieces of output
ended inside a frame. So the rule Spec 2141 gave Claude Code's box holds for Codex as it is: a reading
counts when the cursor is shown, and a reading with it hidden counts only to refuse.

After a resize from 120 to 40 columns, Codex drew nothing for 2.0 s; a paste written 1.2 s after the
resize was drawn only with that next frame, 0.8 s after it was written.

## Desired State

A Codex architect's or builder's conversation view has the box a Claude Code agent's has, in the same
place, with the same controls, wherever Codex allows each (R1). What it sends reaches Codex the way
Codex takes a line (M3), only onto a box known to be empty, under the per-terminal lock, never through the
mailbox (R3, R4). Where Codex differs, the control follows Codex and says nothing new about it; where Codex
cannot do a thing, the control is left out, not imitated. The words name Codex. Approvals stay in the
terminal, as 2410 left them.

## Requirements

### R1. Each control on a Codex tab

| Control (Claude Code's tab today) | Codex tab | How, on Codex | Why |
|---|---|---|---|
| The box: type, Send, Enter sends | **yes** | R3 | M3 |
| A line while the agent works | **yes, it steers** | Enter, as for an idle box: Codex adds the line to the running turn | M4; the terminal's own Enter does the same |
| Queue for after the turn (Codex's Tab) | **no** | not offered | Claude Code's box has no such control; the page adds none |
| Images (attach, paste) | **yes** | each image's path pasted, its `[Image #N]` waited for, then the text (Spec 2337's order) | M1, M3: all four types the page takes attach |
| Stop | **yes** | Esc, only on a reading that shows Codex working (R5) | M4 |
| Esc in the page's empty box stops | **yes** | as Stop | |
| Press Enter in the terminal (a line Codex has not taken) | **yes** | Enter, only when Codex's box holds that line (R6) | M3 |
| Clear it | **yes** | Claude Code's keys (R6) | M2 |
| Drafts: take Codex's draft into the page, put the page's into Codex | **yes** | Issue #2260's rules, Codex's placeholder rule (R7) | M1 |
| The stopped line back in the page's box | **yes** | from the page's own copy, as the record shows (R5.4) | M4: Codex neither records nor returns a line stopped that early |
| Typing history (Up in the page's empty box) | **yes** | unchanged: the page's own | |
| Answering an approval from the page | **no** | stays in the terminal (2410 R7, R8) | out of this issue's scope |
| The live card | **no** | unchanged (`live: false`) | needs Codex's streaming screen read; not this issue |

1. Nothing else changes for Claude Code tabs: every existing test of Claude Code's box, keys, drafts,
   images and words passes unchanged.
2. A Codex Machine Manager stays unserved (2410), so it gets no box.

### R2. The capability and the page

1. Codex's row in `CONVERSATION_HARNESSES` becomes `input: true` (`asks: 'terminal'`, `live: false`
   unchanged). The page then lends the terminal's connection to the view for Codex tabs as it does for
   Claude Code's, and draws the box in the place of "Codex takes typing in its terminal.", which goes.
2. One box: the Claude Code box (`InputBox.tsx`), reused. No new control, no control that only reveals
   another, and no line that only explains. Its notices, its draft words, the sent lines' words and the
   attachment refusals name the tab's program (`program.harness.name`) wherever they now say Claude Code.
   Words that only make sense for Claude Code are not shown on a Codex tab: "Reaches Claude Code as pasted
   text" (Codex records the text itself, M3).
3. The page's own fonts, sizes and controls: nothing in this issue adds a style.
4. Sending, stopping or any answer to either never selects another tab or agent: the view stays on the
   tab it was used from.

### R3. A line into Codex's box

1. **Only onto a box known to be empty.** Tower takes the terminal's per-terminal lock as a line holder
   (`holdSessionToRead(…, 'line', …)`) and writes the line's first byte in the same synchronous step as a
   settled reading (R4) that shows Codex's box empty. Text in the box refuses the line
   (`composer-busy`), no box refuses it (`not-ready`). As for Claude Code: never through the mailbox,
   never a direct PTY write, never past the lock.
2. **Always one bracketed paste**, whatever its length, then Enter `PASTE_ENTER_DELAY_MS` (80 ms) after its
   last piece; never typed in pieces (typed text and Enter becomes a new line, #2427).
3. A line ending in a word that starts with `@` gains one space, as for Claude Code (detail 11): measured,
   the space keeps Codex's popup closed and Enter sends; Codex trims it from the record.
4. A line starting with `/` goes as written, as from the terminal: Codex runs its command, or, for a name
   it does not know, leaves the line in its box (2410 R13.5). Nothing is added for that; a command Codex
   runs without recording it is drawn by the rules that already hold for a line the record does not show
   (`pending.ts`).
5. Images: each path is pasted and its `[Image #N]` waited for before the next (Spec 2337 R4.1, R4.2,
   `IMAGE_ATTACH_WAIT_MS`), then the text and Enter; a placeholder that does not show refuses the line
   (`image-not-attached`). A line with images goes only into an empty box, as for Claude Code.
6. While Codex works, a line is written the same way and steers the running turn (M4). The record shows
   it as a prompt inside that turn, which the sent-line matching (`pending.ts`) takes as it takes any
   prompt after the line was sent.
7. Codex records a line's text, never a paste placeholder (M3): its sent lines are matched by text alone
   (`SentLine.pasted` false), though every one is written as a paste.

### R4. A settled reading of Codex's box

1. The reading is Spec 2141's, with Codex's profile: the mirror has parsed every byte; nothing was written
   to the terminal in the last `INPUT_SETTLE_BEFORE_WRITE_MS`; the cursor is shown (a whole frame, M5).
   A reading with the cursor hidden counts only when it shows no box, and then only to refuse.
2. The box is read with the render gate's classifier and `CODEX_PROFILE`: empty, holding text, or none.
   The box's text is its rows with the marker and the two-space continuation indent taken off.
3. **Working** is Codex's footer `esc to interrupt` under the box (M4). Nothing else counts: the `Working`
   row above the box goes during a turn.
4. **After a resize**, no reading counts until Codex has drawn since the resize (M5: it drew nothing for
   2.0 s, and would not show meanwhile what a person typed). A reading before that is unsettled, and the
   look waits for the next one within its time (`BOX_LOOK_MS`).
5. Codex's paste placeholder `[Pasted Content N chars]` is a placeholder where Claude Code's
   `[Pasted text #N …]` is one (the box then holds text the screen does not show); its image placeholder
   is the same as Claude Code's (`[Image #N]`).
6. An approval dialog, Codex's command list, its `@` popup and any screen without a box read as `none`
   or as text, never as an empty box (M1).

### R5. Stop

1. Esc is written only on a settled reading that shows Codex working (R4.3), with the box empty or holding
   text: measured, Esc stops the turn in either case and leaves the box's text where it was (M4).
2. Never on an idle box: there Esc arms Codex's "edit previous message", and a second would open it. A
   reading without `esc to interrupt` refuses Stop (`not-working`), as it does for Claude Code.
3. Never on an approval: there Esc is "No, and tell Codex what to do differently" (M1). The reading shows
   no box, which refuses Stop; and the page's Stop is not enabled while Codex is waiting on an approval
   (its reporter reports the ask).
4. **A line stopped before Codex recorded it comes back into the page's box.** Codex records a prompt 0.2
   to 0.55 s into its turn; stopped before that, the prompt is neither recorded nor put back into Codex's
   box (M4). When the record
   shows the interrupt after the page's line was written, with no prompt for that line before it, and the
   agent is no longer working, the line (its text and images) leaves the sent lines and is put back into
   the page's box, as Claude Code's stopped line is (Spec 2141 R7.3). If Codex runs it after all (the
   record shows its prompt), it is a sent line and stays one.
5. Claude Code's own machinery after a Stop (the interrupt watch, the hand-back read off Claude Code's
   box) does not run for Codex; its reporter's `Interrupt` ends the turn (2410 R4).

### R6. Press Enter and Clear it

1. Press Enter writes Enter only when a settled reading shows Codex's box holding the connection's last
   line (`holdsLine`: its images' placeholders, then its text, or Codex's paste placeholder for a line of
   more than 1,000 characters).
2. Clear it writes Claude Code's keys for the rows drawn (`clearKeys`), then waits to see the box empty
   (`seenEmpty`), as for Claude Code (M2).

### R7. Drafts

1. Taking Codex's draft: only a box of one row with no placeholder is read whole, as for Claude Code
   (`readableDraft`); otherwise the page says Codex's box holds text it cannot show.
2. Putting the page's draft: one bracketed paste, no Enter. A draft of more than 1,000 characters stays in
   the page, since Codex would show it only as a placeholder (M1), as Claude Code's rule keeps a draft
   Claude Code would show as one.

### R8. The seam

1. The line channel takes lines and keys for a terminal whose agent's harness takes input (the capability
   table's `input`), of the connection's own scope, instead of for Claude Code alone. Its refusal for any
   other terminal names that terminal's program.
2. What differs between Claude Code and Codex is the harness's: its screen profile, whether a line is
   typed or always pasted, its paste placeholder and the length past which Codex draws one, its working
   footer, whether the interrupt watch and the box hand-back run, and how a line stopped before it was
   recorded comes back (R5.4). It is carried by the harness definition (2410 R2), not by `isClaudeCode()`
   branches; one line path serves both.
3. An unverified Codex version is served the box as the view is served (2410 R9). A screen the readings
   do not recognise reads as no box, so a line or a key is refused rather than written.

## Success Criteria

- [ ] SC1: On a Codex tab the view shows the same box as on a Claude Code tab, in the same place, and no
      longer shows "Codex takes typing in its terminal."; at phone width (390 px) and wide (1280 px),
      screenshots in the review folder, phone first.
- [ ] SC2: A line sent from a Codex tab is written, in a replay of the captured screens, as one bracketed
      paste and Enter 80 ms later, only after a settled reading of an empty box, inside a `'line'` hold of
      the terminal's lock; with text in the box, no box, or the cursor hidden it is refused and nothing is
      written (unit tests on the captures, every byte cut where 2141's tests cut).
- [ ] SC3: Stop writes Esc only on a reading showing `esc to interrupt`; it refuses on the captured idle box,
      on the box after `esc again to edit previous message`, and on the approval dialog.
- [ ] SC4: A line whose turn the record shows interrupted before its prompt comes back into the page's
      box with its images, once the agent is idle; a line whose prompt the record shows stays sent (page
      tests on the captured record timelines).
- [ ] SC5: Press Enter, Clear it, taking and putting a draft, and images behave on the captured Codex
      screens as R3, R6 and R7 say, with Codex's placeholders.
- [ ] SC6: A reading within a resize's quiet (M5) is unsettled; the next frame settles it.
- [ ] SC7: Every notice and word on a Codex tab's box names Codex; none names Claude Code.
- [ ] SC8: Every Claude Code test of the box, keys, drafts, images, line channel and words passes
      unchanged; the existing tests that change are only those asserting that a Codex terminal is refused.
- [ ] SC9: No test launches Codex, Claude Code or a Tower on port 4100; the captures are the tests' Codex.
- [ ] SC10: The dashboard browser suite (`dashboard-e2e.yml`) passes once on the gate head, named in the PR.
- [ ] SC11: Sending a line, stopping and pressing a notice's buttons leave the selected tab unchanged.
- [ ] SC12: The verify phase shows the PR's head running on a scratch Tower with a real Codex agent (on the
      architect's word, as for the measurements): a line sent and answered, a line steered, a Stop, an
      image, and a refused line, recorded in the thread.

## Constraints

- Built on 2141's line channel and 2410's seam: one line path, one box, one set of notices.
- A person's line never goes through the mailbox (Spec 2141, Approach 3; the architect's confirmation of
  2026-12-18); it takes the per-terminal lock as a line holder and is written only on a settled reading of
  an empty box (arch-critical: no direct PTY writes, no force-inject).
- Approvals stay in the terminal; the issue says so.
- No test launches a real Codex; the experiment's captures are replayed. The verify phase's real run is the
  architect's word to give.
- The page's own fonts and sizes; no new control that reveals another; no line that only explains.
- Public text carries no paths, session ids or account details: the committed captures are scrubbed
  (`scrub.mts` refuses to write what it can still find).

## Assumptions

- Codex 0.177.4's screen is what the profile reads. Another version may draw differently; readings that
  do not recognise its screen refuse (R8.3), and the next Codex release is checked as 2410's format check
  is.
- Codex's reporter is set up for the agent (2410 R4): without it the view does not show a Codex agent's
  conversation at all, so there is no box to send from.
- The 1,000-character placeholder threshold (M1) holds for text of single-cell characters; a draft or line
  of wide characters past it may show as text or placeholder, which R6.1 and R7 accept either way (both
  forms are read).

## Solution Approaches

### Approach 1: Spec 2141's line channel, per harness (chosen)

The line channel, the settled reading, the key decisions, drafts and images stay one implementation; the
harness definition supplies what differs (R8.2). Codex gets every control 2141 gave Claude Code that Codex
supports, and its tests replay Codex's captures through the same code.

### Approach 2: Codex lines through the mailbox (ruled out)

The message writer already reaches Codex. But a person's line is not a message: the mailbox holds and
retries for a recipient, where the person needs an answer now (sent, or why not), and Spec 2141 ruled it
out for that reason (Approach 3, R8.6). The architect confirmed the same for Codex.

### Approach 3: a second line channel for Codex (ruled out)

A copy diverges from the first with every fix; the issue asks for the seam, not a second copy.

## Open Questions

None blocking. Decided here, for review:

- **Enter steers, Tab is not offered.** Codex's own Enter steers a running turn; Claude Code's page box has
  one send. A queue control would be a new control; the terminal keeps it.
- **The stopped line's return comes from the record** (R5.4), since Codex's box gives nothing back.

## Test Scenarios

1. Replays of the captured sessions (`results/raw-*.jsonl.gz`) into a `SessionScreen`, cut at every byte:
   the settled reading at each cut (empty, text, none, unsettled), the working sign, the placeholders, the
   approval, the popups, the 40-column box, the resize quiet.
2. Line writing: framing (one paste, Enter after 80 ms, the `@` space), refusal on text or no box, the
   lock held as a line, images in order with their placeholders awaited.
3. Keys: Stop's decisions on the captured screens (working with and without text, idle, after the idle
   Esc, approval); Press Enter on a held line, a paste placeholder, another text; Clear it's keys and the
   empty box seen after.
4. Drafts: a one-row draft taken; a two-row or placeholder draft not read; a draft of 1,000 characters put,
   one of 1,001 kept.
5. The page: a Codex tab draws the box, lends the connection, and its words name Codex; the stopped-line
   return from the captured record timelines; no tab switch after send or Stop; Claude Code tabs as before.
6. The dashboard browser suite once on the gate head; Playwright screenshots at 390 px and 1280 px.

## Risks and Mitigation

| Risk | Mitigation |
|---|---|
| A line merges with text a person typed in the terminal a moment before | the lock, the input settle, the whole-frame rule and the resize quiet (R4); a reading that cannot settle refuses |
| Stop arrives as the turn ends, so Esc lands on an idle box | harmless alone (it arms "edit previous message", M4); a second Stop is refused on the idle reading |
| A line stopped just after it was sent is lost | R5.4 puts it back into the page's box |
| Codex's screen changes in a release | readings refuse what they do not recognise (R8.3); the captures are re-run per release with this folder's script |
| The record's `[Image #N]` prefix or trimmed spaces defeat the sent-line matching | the matching already strips leading image placeholders and compares trimmed text; tests on the captured records |

## What gets worse, or is done differently

- On a Codex tab, the line "Codex takes typing in its terminal." gives way to the box. Typing in the
  terminal works as before.
- A line sent from the page while Codex works always steers the running turn. Queueing it for after the
  turn (Codex's Tab) is done in the terminal.
- A line from the page is refused while the terminal's box holds text, as on Claude Code tabs: the page
  says so and offers Clear it, instead of the two texts running together.
- A draft of more than 1,000 characters stays in the page rather than moving into Codex's box.

## References

- Issue #2414; Spec 2410 (R1.2, R2, R4, R7.4, R13); Spec 2141 (details 4, 7, 8, 11; R7.3; Approach 3);
  Issue #2260 (drafts); Spec 2337 (images); Issue #2427 (how Codex takes written text).
- `codev/experiments/2414-codex-input-measurements/` (README, `measure.mts`, `scrub.mts`, `results/`).
- `packages/codev/src/agent-farm/servers/conversation/input/` (line channel, composer, keys, drafts);
  `gate-profiles.ts` (`CODEX_PROFILE`); `packages/types/src/harnesses.ts`; `apps/web/src/conversation/`.
