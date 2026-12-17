# air-2401 thread: a stuck terminal's session opens inline, under its card

## 2026-12-16: implement

Built in the order the architect gave: the open session that never remounts, and the phone height with the
keyboard up, first; then the terminal's code loaded at the first Open; then the host additions.

Decisions:
- The open card's `<li>` never moves in React's tree: `withStuckRow` pins the open row where it was when
  opened, whatever later reads say about it. The card's one button turns from Open into Close in place, so
  focus stays on it.
- When items arrive or leave above the open card, the page does not jump: the panel's scroll position is
  adjusted by how far the card moved within the list's content. Native scroll anchoring is off while a
  session is open, so the two do not fight.
- Opening brings the card's top to the top of the view, so a card leaving above it can always be made up for.
- Height: half of what is seen of the list. At 60%, the account dialog's tall card (about 280 px at 390 px
  wide) plus the session did not fit in 844 px. The architect agreed to half.
- With the keyboard up, the session shrinks to half of what is still seen, while the terminal's grid keeps its
  keyboard-down size; the terminal's keyboard window scrolls the grid so its last rows are the ones in sight.
- The loader for the terminal's code is hand-written (not `React.lazy`), so a failed load is forgotten and
  Close then Open asks again. On failure there is one button, Reload the page, and the line says a reload
  loses what is typed in the list.

Surprises:
- At the architect's request, the stand-in agent gained a full screen (`fill`): earlier output above, the
  dialog or box in the last rows. With it, the choices, the dialog's last row, the line being typed and the
  cursor all stay in sight on a phone with the keyboard up. The browser test holds this.
- When a workspace stops, Tower drops a terminal's socket clients without closing the socket, so an open page
  cannot tell an ended session from one no longer stuck: the card reads "It is no longer stuck." The ended
  wording (from a read with no terminal, or a session-unknown close) is held by unit tests. This is
  pre-existing Tower behaviour; the architect filed it as #2405.
- Emulated touch key presses double a capital and each space in the terminal's own touch input (already
  noted in the 2245 suite). The phone test types through the IME path (`insertText`), as that suite does.

Architect's review of the full-screen pictures: the shape is right, the controls stay as they are. One
change asked: a card no longer stuck, or whose session ended, gets the neutral border instead of the
orange stuck bar (no new colour). Done with `data-state` on the card and one rule in machine.css.

## PR round: the dashboard run, a page fault, and Tower's notices

- The first dashboard run on the PR failed at the phone swipe outside the terminal: the list did not scroll.
  My first guess (the list already at its end) was wrong; the architect suggested Tower's notice. Shown: the
  swipe started on a notice (a stuck agent raises one, fixed over the foot of a phone's page for 4 s), and
  the notice took the finger. With a notice raised, the old test line failed the same way.
- Fix in the page, at the architect's request: Tower's notices take no touch or click
  (`pointer-events: none` on `.toast-container`); What you missed (Spec 2296), which lives in the same
  container and has controls, takes them back. The browser test now raises a notice, starts the swipe on it,
  and on a phone presses a decision row lying under one. The notifications suite (26) still passes.
- To show the at-end case the architect asked for, the rule-2 test also runs in a taller window with no
  decisions below. It found a real fault: when the card above the open one left, the browser had already
  clamped the list's scroll to the shorter list's end before the layout effect ran, so compensating from the
  current scroll jumped the card 170 px. `holdStill` now keeps the scroll it last saw (the person's, also
  recorded on scroll events) and compensates from that.
- The remaining 30 px at 1440 in that state I first called "the list fitting its view" without the numbers,
  then had to correct. Logged step by step: the workspace menu above the list leaves with the card (one
  workspace left), so 151 + 39 px left from above a list scrolled 160; the list fits its view and the card
  moves up by the 30 left over. When the card comes back below, the menu comes back above and the open card
  holds exactly. The test now reckons from the card's place in the list's content at each step.
- `holdStill` keeps its row's element and scroll container instead of looking them up on every scroll (the
  architect's suggestion, for a long list on a phone).
- Claude's second review asked for the user manual's two copies (codev/ and codev-skeleton/), which still
  described the covering session: fixed.
- Once I started a browser run without looking at the machine's load first; since then each run waits for
  the load to be under the architect's limit.

## Second dashboard run: a terminal fault in every tab, and a swipe still not understood

- The second dashboard run failed three of my tests, all passing here. My earlier cause for the phone swipe
  (Tower's notice taking the finger) was shown only on this machine: CI's symptom did not change once notices
  took no touch, so it was not CI's cause, or not its only one. The run kept no pictures, so the test now says
  what it can on a failed swipe (what lies under the start, whether What you missed is there, which events
  reached the page, and whether a wheel at the same point moves the list), and the workflow keeps Playwright's
  results when a step fails.
- The 1440 failure reproduced here once the messages named the terminal's numbers: across the reads its own
  scroll went to its end, with no resize, no new lines and no reconnect. The scroll controller's debug log
  showed it: xterm 5.5 moves its buffer for a person's own scroll with its scroll event suppressed, so the
  controller (listening only to `onScroll`) still believed the terminal was at its end, and its next fit sent
  it there. That is in every terminal. With the architect's word, `ScrollController` also listens to the
  scroll of xterm's viewport element; unit cases cover late events after its own scrolls, a hidden box, and
  output while scrolled up. The browser test now scrolls the terminal up on purpose before the reads.
- On the way, two guesses failed and were dropped by evidence: a replay after a reconnect (no socket opened),
  and xterm's own "ignore the next scroll" flag (two wheel turns failed the same way).
- The CI check for temporary files counted a folder the runner's systemd made for a service; it now leaves
  those out.
- The top of the history: `safeFit` treated a saved place of 0 as a hidden box's reset and went to the end.
  Before removing that guard the architect asked for it to be shown that a hidden box's reset is never taken
  for the person at the top. A new browser test does it at both widths (a workspace's architect hidden by
  its tab or its pane, the stuck session hidden by the Machine view's tab or covered by its conversation, at
  the end, middle and top, quickly and slowly): every place kept, so the guard went.
- That test found a fault of mine: `holdStill` ran while its tab was hidden, recorded every box as 0, and
  moved the list when shown. It now keeps what it held while nothing is laid out.
- Test lessons: a wheel turn that reaches an end carries on to the list, over several frames, after the test
  has put the list back; and Playwright scrolls a button into view before clicking it. The hide-and-show test
  sets the terminal's place by its scrollbar and puts the card at the top before each case.

## Merge

- The phone swipe failed the first three dashboard runs. The third run's kept results showed the cause: in
  CI's Linux headless shell the test's synthesized scroll gesture delivered no touchmove at all. The swipe is
  now made from raw touch events (put down, moved in steps, rested, lifted), and the test fails if no
  touchmove reaches the page. The fourth run (49943409449, on 1b188e244) was green in every step, as were the
  Tests and CLI Integration workflows on their first run.
- The owner approved the PR at the gate (2026-12-17). Not checked, as the PR says: Safari; the ended wording
  live (#2405); what once scrolled a terminal before the fix; a host with more than one Tower end to end.
