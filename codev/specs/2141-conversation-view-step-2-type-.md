# Specification: Conversation view, step 2: type and answer from the page

**This is step 2 of an approved spec**, [Spec 2136](2136-a-conversation-view-for-agent-.md)
(approved by the owner 2026-12-09; step 1, reading the conversation, merged 2026-12-11). Its
requirements R7.2–R7.5, R8.1–R8.11, R9, R10.1, R10.2 and the step-2 parts of R11, R13 and R14 are the
requirements here, unchanged except where the next section says so. They are not copied: a second copy
would drift. "R8.6" and "SC2.3" below are that spec's numbers.

Why now, in the owner's words after turning step 1 on: "the implementation is that when claude is doing
something I can't input text?" Step 1 has no box at all. He wants to type in the view, and to be able to
while the agent works.

## Changes to the approved spec (for the owner)

Each of these changes what the approved text says. Nothing else is changed.

| # | The approved text | Proposed | Why |
|---|---|---|---|
| **C1** | R8.6: Tower reads Claude Code's input box **once** and refuses the line if it is not empty | Tower reads it **only between Claude Code's redraws**, and looks again for up to **1 second** before refusing | Step 1 found that while Claude Code works, about 40% of the pieces its screen arrives in end halfway through a redraw. One look can land on a half-drawn box and refuse a good line, exactly when the owner wants to type. A line is still never written unless the box is seen empty. |
| **C2** | R7.2: Stop sends Esc | The same, **except into a screen only a person may answer** (the "session belongs to another account" dialog, a first-run screen): then it writes nothing and offers **Open terminal** | Issue #2146, merged since, found that Esc on the account dialog ends the session. `afx interrupt` already refuses there. |
| **C3** | R7.2: Esc or Stop, any number of times | **One Stop at a time**: after a Stop, the button reads "Stopping…" and takes no press until the agent's state changes, or 4 seconds pass | A second Esc at an idle Claude Code opens its rewind list, behind the view where nobody sees it. |
| **C4** | R8.11 and R7.3: "Press Enter in the terminal" and "Clear it" write their keys | The same, **only when Claude Code's input box is seen to hold text** | A blind Enter can confirm a dialog the page cannot see: the reason R8.2 already gives for Enter on an empty box. |
| **C5** | R8.1: the box, and a Stop button | Also a **Send** button | On a phone, after dictating, there should be a button to press. Enter still sends. |

## What step 1 changed that this step relies on

- **Typing from the page never takes or changes a terminal's size** (this issue's own comment; Spec
  2202, merged). A window takes the size by being *used as a terminal*: keys, a paste, or a size it
  sends on the terminal's connection. A line, a Stop or a key from the box travels on that connection
  as a separate kind of frame (R13.7), which never counts as use. This is the design decision the
  comment asks for; criterion SC2.17 holds it.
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

**First, typing and Stop.** At the bottom of the conversation there is a box, usable one-handed on a
phone with the keyboard up. The person types a line and presses Send or Enter, whether or not the agent
is working. Within a second the line shows as "Sent". If the agent was busy, it shows as "Queued" until
Claude Code takes it. If the agent was idle, the state line's teamwork word takes over. **Stop** stops the
agent, and the page shows it as stopped within two seconds. A line that could not be sent comes back to
the person, with the reason in plain words.

**Then, answering.** A permission, question or plan is answered on its card, in the page (R9), as far as
the measurement R9.0 asks for allows.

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
   Ctrl+C). Tower removes every control character except newline and tab before writing; a line holding a
   tab is written as a paste (R8.6), so the tab never acts as a key. A box holding only spaces or newlines
   counts as empty.
4. **What "taken" means** (R8.8, R8.11). A line the page sent is taken when, after `written`: the record
   shows a prompt or a queued line with its text (spaces and paste tags aside); or, for a line starting
   with `/`, the record shows that command, or the session changes (as `/clear` does). A turn starting
   only silences "has not taken this line yet". Lines match in the order sent. A line not matched is
   dropped from the page's end-of-conversation list when its session changes or the page reloads.
5. **What a refused Stop or key answers** (R13.7). `key-result`'s `status` gains `not-ready` (C2, C4:
   nothing was written because of what is on screen) and `busy` (Tower could not read the screen). The
   page says "Not stopped: Claude Code is showing something in the terminal", with **Open terminal**, or
   "Not stopped: try again".
6. **Which terminals take lines.** Only one whose agent Tower identifies as Claude Code (R2.1). On any
   other, Tower answers a `line` with `rejected`.
7. **A refused line's timing.** Tower answers every line within 3 seconds plus the time to write it: at
   most 2 seconds for the lock (R8.6) and 1 second of looking (C1). If no settled screen was seen in that
   second the answer is `busy`.

## Success Criteria

**First: typing and Stop.** Spec 2136's SC2.1–SC2.9 and SC2.14–SC2.16 as written there (SC2.15's contract
check covers input and interrupt), and:

- [ ] SC2.17 (auto) Sending lines, pressing Stop and clearing the box, from a phone-sized page while a
      desktop window holds the terminal's size, change neither the size nor who holds it.
- [ ] SC2.18 (auto) At 390×844 with touch, with the on-screen keyboard covering the bottom of the page
      (the browser's visual viewport reduced): the box, Send, Stop and the newest item are in view;
      nothing scrolls sideways; every button is at least 44 px high.
- [ ] SC2.19 (auto) C1: over Claude Code's real recorded output, cut at every point it can arrive in
      pieces, a line is never refused because of a half-drawn screen, and never written while the box
      holds text.
- [ ] SC2.20 (auto) C2–C4: Stop on the account dialog and on each first-run screen writes nothing; two
      Stops inside 4 seconds write one Esc; "Press Enter" and "Clear it" write nothing unless the box
      holds text.
- [ ] SC2.21 (auto) With the terminal's connection given up: pressing Send reconnects, sends nothing, and
      keeps the text; a second press sends it. The same after the page was hidden and shown.
- [ ] SC2.22 (auto) A line carrying Esc, Ctrl+C and a tab reaches the terminal with no control character
      acting as a key.
- [ ] SC2.23 (auto) The connection dropped between a line and its result: the text is kept, the notice
      says it may not have been sent, and nothing is sent again without a press.

**Then: answering.** SC2.10–SC2.13 as written in Spec 2136, revised for what R9.0 finds.

Evidence criteria need a real Claude Code. Each run is proposed to the architect first (commands, model,
directories, cost) and starts on their word.

## Constraints

- Everything in Spec 2136's Constraints, in particular: Claude Code runs unmodified; lines never go
  through the mailbox; the per-terminal lock's order is unchanged; Tower never logs a line's text.
- **With the setting off, nothing changes.** The box exists only inside the view.
- **Codev Cloud** (R12): every step-2 browser test also passes through the prefix stand-in.
- **Who can reach it.** A `line` or `key` frame needs the same key as typing into the terminal, on the
  same connection, and grants nothing that typing there does not.
- **Mixed versions** (R8.9): a page on a Tower too old for lines says so and sends nothing. A page that
  never says `line-hello` sees no change from a newer Tower.
- **Nothing in R9 is built before R9.0 is measured.**

## Assumptions

- Claude Code goes on taking lines while it works and queueing them (measured on 2.1.340; the contract
  check asserts it).
- While Claude Code redraws, it hides the cursor, and shows it when done (every recorded redraw of
  2.1.340). Where that stops holding, lines are refused with `busy`, never written blind.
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

**Important: measured before or during the build, each with its answer if it goes the other way**

1. **Which asks reach Tower under `--dangerously-skip-permissions`** (R9.0). Decides what R9 can offer.
   Blocks R9 only.
2. **How Claude Code treats a long or many-line line from the box.** R8.6 writes it as a paste. Claude Code
   marks long pastes as pasted text, which it treats as possibly someone else's words: wrong for a long
   dictated prompt. If it does so for a line from the box, the plan proposes typing the line with Claude
   Code's own newline key instead, as a change to R8.6, before building it. If not, R8.6 stands.
3. **A line ending in `@path`**, where the file picker may be open when Enter arrives. If the Enter picks
   instead of sending, such a line is written as a paste.
4. **What Esc does while lines are queued**, and how the early hand-back looks (R7.3). Fixes the wording
   and the captures the tests use, not the design.

**For the owner, with the plan:** one PR or two (the plan recommends), and C1–C5.

## Test Scenarios

- **Headline, at 390×844:** idle agent: type, Send, "Sent", then the teamwork word. Working agent: type,
  Send, "Sent", "Queued", then the prompt. Stop: "Stopping…", then "Interrupted" and Idle.
- **Refusals:** the box holds text; a dialog is up; another write holds the lock past 2 seconds; the
  session is gone. Each writes nothing, says why, and gives the text back.
- **Races:** a message delivery and a line, both orders; two pages sending at once; a line right behind a
  line; a line right behind a Stop; Stop as the turn ends by itself.
- **Connection:** dropped while typing, while waiting, while a line awaits its result; given up; an older
  Tower; a Tower restart.
- **Storage:** history and draft limits, the never-kept shapes, storage refused.
- **Size:** SC2.17. **Keyboard up:** SC2.18.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A line lands in a dialog or merges with text in Claude Code's box | Low | High | Written only on a settled screen seen with the box empty (C1); tests over recorded output (SC2.19) |
| Good lines are refused while the agent works | Medium | High: the owner's own complaint | C1's second look; SC2.7 on a real working agent |
| The phone's keyboard hides the box | Medium | High | SC2.18; the owner's phone before merge |
| A Claude Code update changes its redraws, its box or Esc | Medium | Medium | Refuses rather than guesses; the contract check's input and interrupt items |
| Stop leaves "working" on screen for a minute | High if #2128 stays | Medium | R7.5 is in the first part |

## References

- [Spec 2136](2136-a-conversation-view-for-agent-.md), its
  [review](../reviews/2136-a-conversation-view-for-agent-.md) and
  [measurements](../experiments/2136-conversation-view-measurements/README.md)
- Issues #2141 (this), #2128 (working after an interrupt), #2146 (dialogs only a person answers), #2226,
  #2210; Spec 2202 (who sets a terminal's size); Spec 1365's per-terminal lock; experiment 2122
