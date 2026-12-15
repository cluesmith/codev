# bugfix-2365 thread

Issue #2365: on a phone, the Attention request box grows under the person's typing and pushes Send under
the on-screen keyboard.

## Investigate (2026-12-15)

Reproduced on a throwaway Tower (own port, own state and socket dirs), Chromium with touch, the keyboard
simulated as the #2253 suite does (the visual viewport shortened by 300 px, no pan).

Tower page, Attention, the request box, 390×660 (the screen ends at 360):

| Typed | Box | Send |
|---|---|---|
| nothing | 263–299 | 328–360 |
| 1 sentence | 263–322 | 351–383 |
| 2 sentences | 263–344 | 373–405 |
| 4 and more | to 369 | 398–430 |

The issue's table, to the pixel. The workspace page at 390×660 keeps Send in sight to about the eighth
sentence; at 360×560 it loses Send from the fourth.

Root cause, as the issue says:
- `keepFocusedFieldInView` (apps/web `lib/visibleArea.ts`) runs only when the keyboard inset changes.
  The box grows on each keystroke (`useFitHeight`), and nothing brings Send back.
- The box may grow to `max-height: 50vh`; `vh` does not shrink for the keyboard, so the box alone can
  outgrow the visible part of its list.

Found beyond the issue: at 360×560 with a 300 px keyboard the Tower page's header, pane switch and tabs
take 192 px, leaving the Attention list 68 px. An empty one-line box (36), the "Do not type a password"
line and Send need 97 px, so nothing inside the list can show them together there. Told the architect,
with options; going ahead with the mechanism meanwhile.

The architect chose (a) and relaxed the figure: the Tower page down to about 290 px of visible height,
the workspace page down to 360×560; below that, the line being typed wins and Send is reached by
scrolling the list; the limit never under one line, never jumping while typing; check 412×780 with
360 covered too. Known limit noted on the issue in one line.

## Fix (2026-12-15)

All in apps/web `lib/visibleArea.ts`, beside `keepFocusedFieldInView`; `packages/workspace-views` is
untouched, so a host that does not run it keeps today's behaviour.

- With the keyboard up, the focused box whose form has a submit control gets an inline `max-height`:
  the visible part of its scroll containers less what stands under it down to Send, never less than its
  rows, never more than its own `50vh`. Measured when the keyboard comes or goes and on focus, not as
  the text grows, so it holds still while typing. Focus moving to Send (the press) leaves it in place, so
  nothing moves under the finger; the keyboard going removes it.
- After each `input` in that box, with the keyboard up, a frame callback scrolls Send then the box into
  view (the old `keepFocusedFieldInView` body), before the frame is drawn.

Surprise on the way: a ResizeObserver on the box (my first try) was not enough. Once the box stops
growing, Chrome's own caret reveal scrolled the list back by about a line on each new line, taking Send
under the keyboard again. Following `input` instead covers both the growth and that.

Second surprise: at 360 px wide, a count beside Attention ("1 responding") wraps the Tower page's tabs
to two lines: its chrome is then 229 px, not 192, so the Tower page holds from about 330 px visible
there. Told the architect; the test's near-limit screen is 390×600 (tabs on one line).

Tests (packages/codev `bugfix-2253-keyboard.test.ts`, the keyboard suite): the request, question and
reply boxes on both pages, keyboard first, then a word at a time, checking after every word: 390×660
less 300, 412×780 less 360, 390×600 less 300 (both show); 360×560 less 300 (the workspace page both;
the Tower page the line, then Send reached by scrolling the list). On the code before the fix all four
fail (390×660: Send at 351–383 after the first sentence, as in the issue); with it all eight of the suite
pass. Merged main (History, PR 2360) after; re-run waits for the machine's load and the architect's slot.

On the merged head (with main's History change): the four older keyboard tests and the four new ones
pass (the run was paused once for the machine's load, then finished with the new ones). Pictures at
390×660 less 300, before and after, the same typing on both builds, in `codev/reviews/bugfix-2365/`:
the Tower page's request box at 2 and 8 sentences, its question and reply boxes at 8, and the workspace
page's request box at 8. Before, Send is under the keyboard from the first sentence on the Tower page
and the line being typed is cut; after, both show and the box scrolls inside itself.

## PR (2026-12-15)

Whole suite and build passed in porch's checks (the architect's slot). PR #2369 opened, pictures first.
CMAP: codex COMMENT (only the dashboard-e2e link still to fill in), claude APPROVE with notes, none
blocking. Taken: a comment saying why only scroll containers bound the box's room (a clipping box that
grows with its content would give the room it has now). Not taken, answered on the PR: re-measuring on
every window resize (a turn whose inset comes out the same is rare and heals on the next focus); a unit
test of the room arithmetic (the browser tests check it at four screens, failing before the fix).

## dashboard-e2e, first run (2026-12-15)

Run 49611943810 on eb45ee8d6 failed in three of the four new tests (412×780 passed), all on the
workspace page's question box at the first word: my check that the box never gets shorter. An empty box
is as tall as its hint (`useFitHeight`, on purpose), and Linux's wider font wraps "A question before
you give your word" to two lines, so the first word, on one line, makes the box shorter. The test's
starting point was wrong, not the fix (the architect checked AskForm.tsx and agreed). Those three tests
stopped at the first word on Linux, so nothing after it was checked there: the next run is the first
real one. The owner ruled HOLD on the PR meanwhile.

Test fixed: "never gets shorter" counts from the first word; a new check holds the box to at least one
line, measured on an unseen one-row copy of the box (a first try estimated `line-height: normal` as
1.2em and was 1.2 px too tall). Checked locally with the hint wrapped at 330 px (empty 50 px, one line
32 px), and the whole keyboard suite: all pass. Locally a full run of the config once lost the line typed
into a new shell in the older #2253 terminal test (it arrived before the shell was ready); it passed in
CI and in my other runs: named as flaky in the PR, left as it is.

dashboard-e2e on 737b3e6e6 (run 49624775915): passed; the Decisions step 83 passed, 1 skipped, no
retries, so the four new tests ran to the end on Linux for the first time. All 11 PR checks pass on that
head. The owner's HOLD stands until the architect brings it back to them.

## Approved (2026-12-15)

The owner approved PR #2369 on 737b3e6e6 at 20:13 UTC, relayed by the architect; `porch approve` run on
that word. Merged with a merge commit from porch's merge task, on the head that carries porch's final
record and this entry, once `codev check pr` reported CLEAR. Not checked: a real phone.
