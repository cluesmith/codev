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
