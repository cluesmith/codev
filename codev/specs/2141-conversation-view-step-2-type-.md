# Specification: Conversation view, step 2: type and answer from the page

**This is step 2 of an approved spec**, [Spec 2136](2136-a-conversation-view-for-agent-.md)
(approved by the owner 2026-12-09; step 1, reading the conversation, merged 2026-12-11). Its
requirements R7.2–R7.5, R8.1–R8.11, R9.0–R9.8, R9.10, R10.1, R10.2 and the step-2 parts of R11, R13
and R14 are the requirements here, unchanged except where the next section says so. They are not
copied: a second copy would drift. "R8.6" and "SC2.3" below are that spec's numbers.

Why now, in the owner's words after turning step 1 on: "the implementation is that when claude is doing
something I can't input text?" Step 1 has no box at all. He wants to type in the view, and to be able to
while the agent works.

**This spec changes the approved one** (the table below), so it goes to the owner with the plan, and
nothing is built before his word on both.

## Changes to the approved spec (for the owner)

Nothing else is changed.

| # | The approved text | Proposed | Why |
|---|---|---|---|
| **C1** | R8.6: Tower reads Claude Code's input box **once** and refuses the line if it is not empty | Tower uses only a **settled** reading of the box (detail 8), and looks again for up to **1 second** before refusing | Step 1 found that while Claude Code works, about 40% of the pieces its screen arrives in end halfway through a redraw. One look can land on a half-drawn box and refuse a good line, exactly when the owner wants to type. A line is still never written unless the box is seen empty. |
| **C2** | R7.2: Stop sends Esc | The same, **except into a screen only a person may answer** (the "session belongs to another account" dialog, a first-run screen): then it writes nothing and offers **Open terminal** | Issue #2146, merged since, found that Esc on the account dialog ends the session. `afx interrupt` already refuses there. |
| **C3** | R7.2: Esc or Stop, at any time | Stop sends Esc **only when the screen shows Claude Code working** (detail 9), and **one at a time**: after a Stop, the button reads "Stopping…" and takes no press until the agent's state changes, or 4 seconds pass | Esc at an idle Claude Code, twice, opens its rewind list, behind the view where nobody sees it. The served state alone cannot be trusted for this: after an interrupt it says "working" for up to a minute (#2128). |
| **C4** | R8.11 and R7.3: "Press Enter in the terminal" and "Clear it" write their keys | **Press Enter** writes Enter only when Claude Code's box holds **that line** (its text, or Claude Code's placeholder for it when it was written as a paste); **Clear it** only when the box holds text | A blind Enter can confirm a dialog the page cannot see, or send what someone else is typing at the terminal. |
| **C5** | R8.1: the box, and a Stop button | Also a **Send** button | On a phone, after dictating, there should be a button to press. Enter still sends. |

## Additions by the architect (2026-12-11, with the plan's approval)

Drawn from the owner's words that day about the Conversation | Terminal switch ("appears sometimes and
disappears other times", "extraneous buttons"). The architect added them and told the owner; they need
no new review round.

| # | The approved text | Added |
|---|---|---|
| **D1** | R7.2: "a Stop button while the agent works" | **Send and Stop keep fixed places.** Nothing in the box's row appears, disappears, moves or resizes when the agent starts or stops working: Stop is always there, disabled while the agent is idle, and "Stopping…" fits Stop's own width. |
| **D2** | R8.4's two clear actions, in View options | **No new button in the view's header, and nothing new on a terminal tab.** The clear actions go behind the one options button issue #2226 leaves in the header. The terminal stays every tab's default; the box exists only in a tab the person turned to Conversation. |
| **D3** | R8.7, R8.10: the page's own line shown as sending, sent or queued | **A line sent from the box is drawn as the person's prompt from the moment it is sent** (on the left, with the prompts' own background), with Sending, Sent or Queued as a small word on it, so it does not change shape when the record shows it. The issue's "one column: his prompts on the left with their own background". |

## What step 1 changed that this step relies on

- **Typing from the page never takes or changes a terminal's size** (this issue's own comment; Spec
  2202, merged). A window takes the size by being *used as a terminal*: keys, a paste, or a size it
  sends on the terminal's connection. A line, a Stop or a key from the box travels on that connection
  as a separate kind of frame (R13.7), which never counts as use. This is the design decision the
  comment asks for; SC2.17 holds it.
- **The covered terminal says nothing about size** (R2.6, as amended 2026-12-10), so a page showing the
  conversation still sizes nothing once it can type.
- **Queued lines are already drawn** from the record (R8.10), and a line Claude Code takes into a running
  turn is drawn there as a prompt (R4.1, as amended). This step adds only the lines the page itself sent.
- **One conversation stream per pane, one dark theme** (step 1's two amendments, A and B).
- **Step 1's known limit:** after an Esc, a new prompt counts as the same turn until the interrupt is
  read. Fixing #2128 (R7.5, still open) removes it.

## Problem Statement

A person reading an agent's conversation in the dashboard cannot say anything to it. To type, to stop it,
or to answer it, they must switch the tab to the terminal, which on a phone is a narrow screen of wrapped
text with a row of virtual keys. The owner meets this every time he opens the view, and most of all while
the agent works, which is most of the time.

## Current State

- The view draws the conversation, the reply in progress, queued lines and the agent's state. Its bottom
  line is the state line; there is no box.
- Typing is possible only in the terminal. Claude Code takes lines while it works and queues them.
- An ask (a permission, a question, a plan) is drawn as "Claude Code is asking in the terminal", with
  **Open terminal**.
- After an interrupt, the page (and every other surface) shows the agent as working for up to a minute
  (#2128, open).
- Under the view, the terminal's connection gives up after six failed tries, and the button that revives
  it is covered by the view. On a phone that has slept, the connection is often gone.

## Desired State

**Part one: typing and Stop.** At the bottom of the conversation there is a box, usable one-handed on a
phone with the keyboard up. The person types a line and presses Send or Enter, whether or not the agent is
working. The line shows at once as "Sending…", and as "Sent" within a second of Tower writing it (Tower
answers within about 4 seconds at worst, detail 7). If the agent was busy, the line shows as "Queued"
until Claude Code takes it; if it was idle, the state line's teamwork word takes over. **Stop** stops the
agent, and the page shows it as stopped within two seconds. A line that could not be sent comes back to
the person, with the reason in plain words. While Claude Code shows a dialog in the terminal (an ask, a
first-run screen), lines are refused with "Claude Code is showing something in the terminal", and **Open
terminal** is there to answer it.

**Part two: answering** a permission, question or plan on its card, in the page (R9), for each kind of
ask that the measurement R9.0 finds can be answered that way (detail 10). The plan recommends that part
two be an issue and a pull request of its own, so that part one reaches the owner first.

### Details the approved spec leaves open, settled here

These fill gaps; they change nothing the approved text says.

1. **The connection drops while a line awaits its result.** The page cannot know whether it was written.
   It shows "The connection dropped: this may not have been sent", puts the text where R8.8 puts a refused
   line, and never sends it again by itself. If the record later shows the line, the notice goes. Lines
   still "Waiting to send" (R8.7) come back to the box the same way, as not sent.
2. **A connection that gave up.** The page starts trying again, afresh, when the person presses Enter or
   Send, when the page becomes visible again, or when the device comes back online. It never sends a line
   by itself on reconnecting (R8.9).
3. **Control characters.** A pasted line can carry characters that act as keys in a terminal (Esc,
   Ctrl+C). The page and Tower both remove every control character except newline and tab, and turn
   `\r\n` and `\r` into newlines; a line holding a tab is written as a paste (R8.6), so the tab never
   acts as a key. When the page removed any, the sent line says "N control characters removed". What is
   left being only spaces and newlines counts as an empty box: the page sends nothing, and Tower answers
   such a `line` with `rejected` and writes nothing.
4. **What "taken" means** (R8.8, R8.11). A line the page sent is taken when, after `written`, the record
   shows a prompt or an enqueued line holding its text, with white space and paste tags aside. A line
   written as a paste also matches Claude Code's placeholder for a paste (`[Pasted text #N …]`), and a
   placeholder matches the oldest such line still waiting. A line starting with `/` is also taken when the
   record shows that command, or when the session changes (as `/clear` does). Lines match in the order
   sent. A turn starting does not take a line; it only silences "Claude Code has not taken this line yet".
   A line never matched leaves the page's list when its session changes or the page reloads.
5. **What a refused key answers** (R13.7). `key-result`'s `status` gains `not-ready` (nothing was written
   because of what is on screen: C2, C3, C4) and `busy` (no settled reading, detail 8). The page says, for
   Stop, "Not stopped: Claude Code is showing something in the terminal", "Not stopped: Claude Code is not
   working" or "Not stopped: try again"; for Press Enter, "Not pressed: Claude Code's input box does not
   hold this line"; for Clear it, "Claude Code's input box is already empty". `shift-tab` (step 3's mode
   button) is `rejected` in this step.
6. **Which terminals take lines.** Only one whose agent Tower identifies as Claude Code (R2.1). Tower
   answers a `line` or `key` to any other terminal with `rejected` and writes nothing.
7. **How long a line can take, and the lock.** Tower waits at most 2 s for the lock (R8.6), then holds it
   while it looks for a settled reading (at most 1 s, C1) and writes (under 0.8 s for the largest line,
   64 KiB): so it answers within about 4 s, and holds the lock under 2 s. An operator action behind a line
   (a Stop, `afx interrupt`) therefore waits within its unchanged 2 s ceiling; a delivery behind it
   declines and is retried by the mailbox, as it is today. With no settled reading in that second the
   answer is `busy`.
8. **A settled reading** of Claude Code's box (C1, C3, C4). A reading counts only when every byte the
   terminal has sent is parsed into Tower's screen mirror; the mirror shows a whole frame (the cursor is
   shown: Claude Code hides it while it draws a frame and shows it when the frame is done, in every
   recording of 2.1.340); and nothing was written to the terminal in the last 300 ms (the delivery gate's
   input settle), so a line right behind another line, a Stop or a keystroke sees what that drew. The box
   is then read with the render gate's own classifier, as it is: empty, holding text, or not there.
   **One exception, found building it (2026-12-11):** Claude Code draws its dialogs (an ask, a first-run
   screen, the account dialog) with the cursor hidden and leaves it hidden while they wait (the
   `permission` capture, and every first-run and account-dialog recording). A reading with the cursor
   hidden still counts when it shows one of those screens: it can only refuse (no input box), so a line
   or a key is never written on it, and the refusal names the screen as C2 and detail 5 say. Without it
   every dialog would answer `busy`, never "Claude Code is showing something in the terminal". The
   render gate, message delivery and the mailbox's own settling are not changed. The mailbox's
   composer-stability clock (#1664) is not used for lines: it needs the box unchanged across readings for
   250 ms, a rule of time; this one decides from a single reading, so the tests can cut Claude Code's
   recorded output at every byte and know the answer.
9. **Claude Code working, on screen** (C3). A settled reading that shows Claude Code's status line (the
   live card's `STATUS_LINE`), its "esc to interrupt" footer, or one of the ask dialogs R9.6 names. These
   are contract facts, checked per release. On 2.1.345 an ask's last row ends in "esc to cancel" in either
   case ("Esc to cancel · Tab to amend" for a permission, "enter to select · esc to cancel" for a
   question), and a plan asks "Would you like to proceed?"; the markers are read without regard to case.
   **Measured in phase 1's captures:** while text sits in Claude Code's box and a reply streams, it
   shows neither the status line nor "esc to interrupt", so such a screen does not read as working; Stop
   there is phase 6's to decide.
10. **Part two, decided now for each outcome of R9.0** (Spec 2136 gave this decision to this spec). For
    each kind of ask (a permission, a question, a plan) under `--dangerously-skip-permissions`:
    - **It reaches the PermissionRequest hook, with Claude Code's dialog drawn during the hook:** R9.1–R9.8
      and R9.10 as approved, and SC2.10–SC2.13 for it.
    - **It never reaches the person at all** (that mode runs it without asking): nothing to answer; no
      card; SC2.10's item for it is dropped.
    - **It asks in the terminal but never reaches PermissionRequest:** it stays the "waiting in the
      terminal" card (R9.9); SC2.10's item for it is dropped; another way to answer it is a new issue.
    If no kind reaches PermissionRequest, part two builds nothing and is closed with the measurement.
    **Measured 2026-12-11 (Claude Code 2.1.345): the first branch holds for all three kinds.** A permission
    forced by an ask rule, a question and a plan each reach PermissionRequest with the dialog drawn during
    the hook's hold, and the hook's answer is taken; ordinary tool use never asks in that mode. Part two
    builds R9.1–R9.8 and R9.10 for all three, as an issue of its own: **#2230**, which starts after this
    step's pull request merges.
    (`codev/experiments/2141-type-and-answer-measurements/`.)
11. **How a line is framed** (R8.6, measured before it is built). R8.6 writes a line of more than 256
    bytes, or of several lines, as one bracketed paste. Claude Code records a long paste inside
    `<pasted_content>` tags, which tell the model the words may not be the person's own: wrong for a long
    dictated prompt. So, measured first:
    - **If Claude Code records such a line from the box as typed text** (no paste tags): R8.6 stands.
    - **If it records it as pasted text:** a line is typed instead, in the pieces and gaps the measurement
      finds recorded as typed text, with each newline as the key Claude Code takes for a new line without
      sending; Enter after, as R8.6 says. A line holding a tab stays a paste, and so does a line too long
      to type within detail 7's 0.8 s at that pace, with the note below.
    - **If no typed form is recorded as typed text either:** R8.6 stands, and the box says under a long or
      several-line line "Reaches Claude Code as pasted text".
    Whichever holds, a line whose last word starts with `@` is written with one space after it, so that
    Claude Code's file picker, open while the path is typed, has closed when Enter arrives.
    **Measured 2026-12-11 (Claude Code 2.1.345): the second branch holds.** A 1,119-byte line of six lines
    written as one paste is recorded inside `<pasted_content>` tags; typed in 100-byte pieces 15 ms apart,
    each new line as LF, it is recorded as typed text with every new line. (Shorter pastes, 69 bytes of
    three lines and 526 bytes of one, were recorded as typed text.) So a line is typed at that pace; one
    holding a tab, or too long to type within 0.8 s (over 4,700 bytes: at that pace, with the shortest pieces
    UTF-8 can force, the longest that still writes within 0.8 s), stays a paste with the note.

## Success Criteria

**Part one: typing and Stop.** Spec 2136's SC2.1–SC2.9 and SC2.14–SC2.16 as written there (SC2.15's
contract check covers input and interrupt), and:

- [ ] SC2.17 (auto) Sending lines, pressing Stop and clearing the box, from a phone-sized page while a
      desktop window holds the terminal's size, change neither the size nor who holds it.
- [ ] SC2.18 (auto) At 390×844 with touch, with the on-screen keyboard covering the bottom of the page
      (the browser's visual viewport reduced): the box, Send, Stop and the newest item are in view;
      nothing scrolls sideways; every button is at least 44 px high.
- [ ] SC2.19 (auto) Detail 8: over Claude Code's real recorded output, read after every byte, a reading is
      settled only on whole frames, a line is never refused because of a half-drawn screen, and never
      written while the box holds text.
- [ ] SC2.20 (auto) C2–C4: Stop on the account dialog and on each first-run screen writes nothing; Stop at
      an idle Claude Code writes nothing, even while the served state still says working; two Stops inside
      4 seconds write one Esc; Press Enter writes nothing unless the box holds that line; Clear it writes
      nothing on an empty box; each says why (detail 5).
- [ ] SC2.21 (auto) With the terminal's connection given up: pressing Send reconnects, sends nothing, and
      keeps the text; a second press sends it. The same after the page was hidden and shown.
- [ ] SC2.22 (auto) A line carrying Esc, Ctrl+C and a tab reaches the terminal with no control character
      acting as a key, and the page says how many it removed; a line of control characters alone is not
      sent, and Tower rejects it.
- [ ] SC2.23 (auto) The connection dropped between a line and its result: the text is kept, the notice
      says it may not have been sent, and nothing is sent again without a press.
- [ ] SC2.24 (auto) Detail 4, over recorded entries: a line taken as a prompt, as a queued line then a
      prompt, as a command, and by a session change; two equal lines matched in order; a pasted line
      recorded inside paste tags and as a placeholder; a line never taken offered "Press Enter" after 3 s,
      and not when a turn started.
- [ ] SC2.25 (auto) Detail 6: a `line` or `key` to a shell, a codex agent or an agent Tower cannot
      identify is `rejected` and writes nothing.
- [ ] SC2.26 (auto) Detail 7, on a controlled clock: every line is answered within the bound; a screen
      that never settles answers `busy` after 1 s of looking; a Stop behind a line waits no longer than
      the line's hold.
- [ ] SC2.27 (contract check, evidence) Detail 11: a long line, a line of several lines and a line ending
      in `@path`, sent from the box to a real Claude Code, are each taken whole and recorded as the
      framing chosen says.
- [ ] SC2.28 (auto) D1: the positions and sizes of the box, Send and Stop are the same with the agent
      idle, working and stopping, at 390×844 and at desktop width.
- [ ] SC2.29 (auto) D3: a sent line keeps its place, width and background from Sending to its prompt in
      the record; D2: the view's header and a terminal tab carry no control they did not carry before.

**Part two: answering.** SC2.10–SC2.13 as written in Spec 2136, for the kinds of ask detail 10 keeps.

Evidence criteria need a real Claude Code. Each run is proposed to the architect first (commands, model,
directories, cost) and starts on their word.

## Constraints

- Everything in Spec 2136's Constraints, in particular: Claude Code runs unmodified; lines never go
  through the mailbox; the per-terminal lock's order is unchanged; Tower never logs a line's text;
  message delivery, the render gate and interrupt are untouched (detail 8; R7.5's fix only observes an
  interrupt after it is written).
- **With the setting off, nothing changes.** The box exists only inside the view.
- **Codev Cloud** (R12): every step-2 browser test also passes through the prefix stand-in.
- **Who can reach it.** A `line` or `key` frame needs the same key as typing into the terminal, on the
  same connection, and grants nothing that typing there does not.
- **Mixed versions** (R8.9): a page on a Tower too old for lines says so and sends nothing. A page that
  never says `line-hello` sees no change from a newer Tower.
- **Nothing in R9 is built before R9.0 is measured; the line's framing is not built before detail 11 is
  measured.**

## Assumptions

- Claude Code goes on taking lines while it works and queueing them (measured on 2.1.340; the contract
  check asserts it).
- Claude Code hides the cursor while it draws a frame and shows it when done (every recording of 2.1.340;
  step 1's live card relies on the same). Where that stops holding, readings never settle and lines are
  refused with `busy`, never written blind; the contract check catches it first.
- Two changes land beside this one and are merged in when they do: issue #2226 (the Conversation |
  Terminal switch becomes one icon in the agent's pane) and issue #2210 (Refresh in the terminal).

## Solution Approaches

### Approach 1: a line on the terminal's own connection (chosen; as approved)

R13.7's frames on the websocket the covered terminal already holds. The connection is what tells the
person whether they are connected; results come back in order; no size is taken (above). Cost: the
terminal component must lend its connection to the box.

### Approach 2: a separate HTTP route for lines

Simpler to call, but a second connection whose health says nothing about the terminal's, no order between
lines and the keys around them, and a second place to check who may type. Not chosen.

### Approach 3: the mailbox (`afx send`)

It exists and is safe, but it waits for quiet, is audited and framed as a message, and shows the agent
"a message from…" instead of the person's words. The approved spec rules it out (R8.6).

## Open Questions

**Critical:** none.

**Important: measured first, each outcome already decided above**

1. Which asks reach Tower under `--dangerously-skip-permissions` (R9.0; detail 10).
2. How Claude Code records a long or several-line line, a typed one, and one ending in `@path`
   (detail 11).

**Nice to know:** what Esc does to lines already queued, and how the early hand-back looks (R7.3). It
fixes wording and the recordings the tests use, not the design.

**For the owner, with the plan:** C1–C5, and one pull request or two (the plan recommends two).

## Test Scenarios

- **Headline, at 390×844:** idle agent: type, Send, "Sent", then the teamwork word. Working agent: type,
  Send, "Sent", "Queued", then the prompt. Stop: "Stopping…", then "Interrupted" and Idle.
- **Refusals:** the box holds text; a dialog is up; another write holds the lock past 2 seconds; the
  session is gone; a codex agent. Each writes nothing, says why, and gives the text back.
- **Races:** a message delivery and a line, both orders; two pages sending at once; a line right behind a
  line; a line right behind a Stop; Stop as the turn ends by itself; Stop at an idle agent the state still
  calls working.
- **Connection:** dropped while typing, while waiting, while a line awaits its result; given up; an older
  Tower; a Tower restart.
- **Storage:** history and draft limits, the never-kept shapes, storage refused.
- **Size:** SC2.17. **Keyboard up:** SC2.18.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A line lands in a dialog or merges with text in Claude Code's box | Low | High | Written only on a settled reading of an empty box (detail 8); tests over recorded output (SC2.19) |
| Good lines are refused while the agent works | Medium | High: the owner's own complaint | C1's second look; SC2.7 on a real working agent |
| A long dictated prompt reaches the model as pasted text | Medium | High | Detail 11, measured before it is built |
| The phone's keyboard hides the box | Medium | High | SC2.18; the owner's phone before merge |
| A Claude Code update changes its redraws, its box or Esc | Medium | Medium | Refuses rather than guesses; the contract check's input and interrupt items |
| Stop leaves "working" on screen for a minute | High if #2128 stays | Medium | R7.5 is in part one; C3 keeps Stop safe meanwhile |

## References

- [Spec 2136](2136-a-conversation-view-for-agent-.md), its
  [review](../reviews/2136-a-conversation-view-for-agent-.md) and
  [measurements](../experiments/2136-conversation-view-measurements/README.md)
- Issues #2141 (this), #2128 (working after an interrupt), #2146 (dialogs only a person answers), #1664
  (the mailbox's composer settle), #1567 (long writes and pastes), #2226, #2210; Spec 2202 (who sets a
  terminal's size); Spec 1365's per-terminal lock; experiment 2122
