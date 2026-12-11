# bugfix-2210 thread

Issue #2210: Refresh gives no real redraw when the window's size is already the terminal's; plus two
items the architect added: a freshly opened window's picture, and a double resize, one column apart, on
the first click that takes the size back from `afx attach`.

## 2026-12-11 investigate

Set up with `pnpm install --offline --frozen-lockfile` (store only). Reproduced on main's code (5d18dbce8)
in headless Chromium on a scratch Tower (own port, state and socket directories) with a stand-in that
draws only when its terminal's size really changes
(`packages/codev/src/agent-farm/__tests__/e2e/bugfix-2210-refresh.test.ts`). Three for three:

1. **The owner's picture.** A narrow window takes the size of a wide one; the stand-in, like Ink, erases
   as many lines as it drew, but the narrowing has wrapped them into more, so the top of the old frame
   stays above the new one. Refresh changes nothing: it sends `take` at the size the terminal has, and
   the kernel raises no window-change signal for that.
2. **The same on the alternate screen**, with rows of an earlier frame left at the top.
3. **The double resize**: 100x30, then 176x60, then 177x60 for one click.

Root causes:

- Refresh only ever sends a size. `PtySession.redrawForViewer()` (Spec 2202) is the mechanism that makes
  a program redraw at an unchanged size, and no window can ask for it.
- A redraw alone would not cure the owner's picture: the leftover rows are in Tower's own screen copy
  too, above what the program erases. They have to go first, everywhere, or a page reloaded after
  Refresh shows them again.
- A window opened after a Tower restart gets a snapshot of a screen copy rebuilt from the session
  process's replay. Spec 2202 redraws only when there is no snapshot at all.
- xterm's DOM renderer says a cell is `round(columns x cell) / columns` wide, so the same pane fits 176
  columns measured while 100 are drawn and 177 measured while 176 are. The window takes 176, re-fits,
  and reports 177. (The WebGL renderer does not round, so only windows without it are affected.)

## 2026-12-11 fix

- **Refresh** sends a new `redraw` frame (types: `ControlMessage`), from any window, and no size.
  Tower's `PtySession.requestRedraw()` runs Spec 2202's `redrawForViewer()` wiggle, bounded: never
  within 1 s of a person's typing, never twice within 4 s; asks made meanwhile share one.
- **The clear.** Before the shrink, Tower computes from its screen copy the bytes that push what the
  screen shows into the scrollback, keeping the cursor where the program left it
  (`SessionScreen.clearSequence()`; none mid-escape, inside a scrolling region or in origin mode). They are
  written just before the program's first output after the shrink, if that output draws in place
  (`drawsInPlace`: hides the cursor, opens a synchronized frame, erases the screen, positions at a row,
  or moves up two or more rows). Through `onPtyData`, so the copy, the ring, the log and every window get
  the same bytes. A shell's prompt redraw and a silent program clear nothing.
- **A window opening on a rebuilt screen.** `PtySession.screenRebuilt` is set when Tower adopts a
  session and seeds its copy from the replay, and cleared only when the size really changes. A window
  whose snapshot is of such a screen is owed the same redraw as Spec 2202's no-snapshot window, once it
  says what it fits. Not a second mechanism: the one owed-redraw path now reads a predicate.
  Bug found while checking it by hand after a scratch Tower restart: a window taking the size it
  already had counted as a resize and cleared the flag. Fixed, with a test line.
- **The double resize.** The page measured a cell from `dimensions.css.cell`, which the DOM renderer
  rounds by the grid it draws; it now measures from `dimensions.device.cell` / devicePixelRatio, and a
  holding window's grid is resized to that same fit instead of the fit addon's own.
- The program sees exactly one shrink and one restore per redraw, so `resizeCount` goes up by 2. The
  size, the holder and when it was set are unchanged; the suite asserts both.

Checked: every unit test I added fails with its line of the fix taken out (a mutation script over 14
lines of the fix: all 14 caught; one, a type-only change, is not a behaviour). Browser suite on a scratch
Tower: 3/3 for Refresh and the take after `afx attach`, before/after screenshots at 700x500 and 390x844.
Restart path by hand on a scratch Tower: before the fix to the flag, no redraw; after it,
`viewer-redraw … outcome=drew` and the program saw `125x45`, `125x46`, the picture whole.

## 2026-12-11 pr: CMAP round 1

- codex: REQUEST_CHANGES. The clear was decided on the first output chunk after the shrink, and a
  chunk boundary means nothing: a title set first, or an escape sequence cut across two chunks,
  dropped it. Right. Now output that changes nothing on the screen (complete OSC, colours, bell,
  modes other than the screen-switching ones) leaves the clear waiting; a sequence cut at a chunk's
  end is held back (at most 512 bytes) until the next chunk completes it; anything held goes out when
  the redraw ends. Three tests, each failing with its line removed.
- claude: APPROVE, with notes taken in place: `drawsInPlace` counts a home and a one-row move
  (`ESC[H`, `ESC[5H`, `ESC[5d`); the redraw promise has a rejection handler (tested); the page's pixel
  ratio falls back to 1; a comment on why the clear, worked out before the shrink, lands right;
  arch.md says the clear reaches windows connected through Tower, not `afx attach`. Not taken: an
  overall deadline on the typing pause. The issue says the redraw never comes during a person's
  typing, so Refresh waits for the pause however long it is.
- After both: browser suite 44 passed; restart check by hand still redraws once (`outcome=drew`).

## 2026-12-11 pr gate: the architect's check with a real Claude Code

The architect asked, before recommending the PR: does a program that redraws only its live region
come back nearly empty after Refresh, the reply one scroll up? The stand-in redraws a whole frame;
Claude Code might not. Checked with Claude Code 2.1.345 (`--model haiku`) on scratch Towers through
the repository's helper, the architect's word on each step.

- **Claude Code redraws the whole screen.** Its answer to the shrink and restore is a home, an erase
  of every row, and the whole frame drawn again. So after the clear, everything that was on screen is
  on screen again: idle with a conversation above the box, 30 of 30 rows still shown; the
  narrowed-then-widened case, 29 of 29, the leftover fragments gone. The concern does not hold for
  this version.
- **The cost, before the change below: one copy of the screen per Refresh in the scroll history.**
  The clear pushed the shown rows up before the program redrew them; four Refreshes, four extra
  copies of each row.
- **After a scratch Tower restart** (run folder under home: Tower kills a temp workspace's sessions on
  restart rather than reconnecting them), the first window opened gets the redraw
  (`outcome=drew`); Claude Code's header and box stay on screen. Only the start-up screen was above
  the box in this run: resuming the earlier session could not be done in another folder.
- Not seen: a Refresh while Claude Code works (it needs a model turn; dropped by the architect).
- Learned on the way: Claude Code 2.1.345's bash mode (`! cmd`) sends the output to the model (one
  Haiku turn, the only one used); `/release-notes` opens a dialog; `--resume` with Tower's
  `--session-id` needs `--fork-session`; the conversation stream is off on a scratch Tower.

## 2026-12-11 pr gate: a whole-screen redraw is erased, not pushed

The architect asked for the change I offered: every terminal the owner has is Claude Code, and the
push bought nothing there but a duplicate per Refresh and per first window after a restart.

- `howItRedraws` reads the app's answer in order: the cursor sent home or the screen erased before
  any move up or text is a whole redraw (Claude Code), and the clear only erases; a move up or text
  first is a partial one (Ink's bottom-up erase, the stand-in), and the screen is pushed first, as
  before. Titles, colours, modes and moves down or along a row settle nothing; an erase of any
  kind before the home is a partial one (codex, round 3).
- An answer that has not settled it yet is held back, like the cut escape before it: at most 512
  bytes, or until the redraw ends; either way it is then pushed, the old behaviour.
- `SessionScreen.clearSequence` returns both forms, `{ push, erase }`.

Checked: unit tests over bytes in Claude Code's shape (made up, not the recorded ones), cut before
the home and inside a private sequence; three redraws leave the scrollback as it was; the Ink-style
answer still pushes. Each of the 10 new lines fails a test when taken out. Browser stand-in suite 44
passed. The same real Claude Code check (resumed with `--fork-session`, no model turn, record
checked before any key): cases 1, 3, 4, scroll history unchanged after the first window's redraw and
three Refreshes (9 → 9, 31 → 31, 0 → 0), the screen as before, case 3 clean. Turns used in total: 1.

Review of this change: codex round 3 REQUEST_CHANGES. Taken: a row erase before the home now reads
as a partial redraw (pushed: the safe direction; Claude Code sends none there), and an OSC whose
`ESC \` is cut after the ESC is held like any cut sequence (it ended the wait). Declined: held output
is invisible to the wiggle's timing; the clear still goes in front of every byte the app drew, so
the only effect is the 1 s first-output wait in that case. Round 4: APPROVE. On the final code the
real Claude Code check again: cases 1, 3, 4, scroll history unchanged, no model request.

## 2026-12-11 pr gate: case 2, Refresh while Claude Code streams

The owner ruled work goes on on usage credits; the architect asked to close the case left open. One
model turn (Haiku, about 600 words of plain prose, no tools), both windows open (1400x900 holding the
size, a 390x844 phone not). Refresh as the reply began and again about 2.5 s later: the two redraws
ran at 2.3 s and 6.3 s after the prompt, while the reply streamed (to 9.9 s); each was answered by
Claude Code's whole-screen redraw, so the clear was the erase. Afterwards the reply (714 words) is
whole and in order, every one of its 31 sentences exactly once, in Tower's copy and in both windows'
full buffers, scroll history included; no earlier row gained a copy. Tower logged `drew` twice. A
second turn was not needed. Turns used in total: 2 (the bash line earlier, this one).

## 2026-12-11 pr gate approved

The owner approved the pr gate (RULED main-239, 18:51 UTC: approve and merge), relayed by the
architect. Merging through porch's merge task.
