---
approved: 2026-12-10
validated: [codex, claude]
---

# Specification: One terminal, several windows: the size belongs to the window in use

## Problem Statement

A terminal has one size, because it has one PTY. When the same terminal is open in several
windows (two browser tabs, a laptop and a phone, the dashboard and VS Code), every window fits
itself and sends its own size, and Tower applies whichever arrived last. Every other window then
shows output drawn for a size that is not its own.

The owner sees this more and more as he opens Tower from several devices: lines wrapped in the
wrong place, full-screen apps (agy most of all) drawing over themselves. The window being used
gets resized by a window nobody is looking at.

## Current State

**What sends a size today.** Tower applies every size request as it comes, from any window, with
no idea which window it is.

- Dashboard and Tower page terminal (one component): on opening, after the replay is drawn, on
  every re-fit (window resize, layout change, tab shown again), on every reconnect, and on the
  refresh button. A hidden tab does not re-fit, but on reconnect it sends the size it last had.
- VS Code: on connect, on every panel size change, and a one-row "nudge" on connect and (opt-in)
  on window refocus.
- `afx attach` (and `afx manager attach`): on start and on every window resize, through Tower.
- Tower itself: the #2164 repaint nudge shrinks by one row and restores.

**Measured on a scratch Tower** (two headless browser pages on one shell, running a stand-in
shaped like agy: a full-width frame redrawn in place by erasing its last few lines):

- Opening a 700 px window took the size from a 1400 px one (177×60 → 87×30) within 50 ms.
- A 20 px re-fit of the first window took it back (→ 174×60).
- Typing in a window did **not** take the size.
- A reconnect took it (the window re-sent its size).
- A **hidden** pane (as an inactive tab is) took it on reconnect, with nobody looking at it.
- A phone opening squeezed the agent on the desktop to 47 columns.
- The window narrower than the size showed exactly the owner's picture: each frame line wraps,
  the in-place redraw misses the wrapped halves, frames stack on top of each other.

**A second cause, confirmed.** A newly opened window gets a replay drawn at the size of the
moment, and writes it into its own, different grid. Its history stays garbled even after it takes
the size and the app redraws its current frame.

Tower's recorded size matches the real PTY size (the architect measured 71 of 71), and the
render gate's mirror follows it (#1482). The disagreement is between the PTY and the windows.

Not reproduced on their own: "one word per line" (what an app draws when a very narrow window
holds the size) and "first letter in the last column" (a line wider than the window). Both follow
from the same rule.

## Desired State

### The rules

1. **One window holds the size at a time, or none does.** Only the holder's window size is
   applied. Other windows' sizes are recorded, not applied.
2. **A window takes the size when the person uses it:** types or pastes in it, focuses it
   (clicks or taps into the terminal, or returns to its window with the terminal focused), or
   presses **Use this window's size** (the refresh button does the same).
3. **When nobody holds it**, the first window to report its size takes it: on opening the
   terminal, on reconnecting, or on being shown again. This keeps today's one-window experience
   unchanged.
4. **Hidden windows never take it on their own.** An inactive tab, a collapsed pane or a
   background page sends no size. It sends its size when it is shown again (rule 3 applies then).
5. **The holder leaving.** When the holder closes or disconnects, nobody holds, and the size
   stays as it is until a window takes it under rule 2 or 3. A holder that reconnects quickly
   takes it back under rule 3, unless another window took it meanwhile. `afx attach` is the
   exception: Tower cannot see it leave (below).
6. **Everyone is told.** Tower tells every window the real size and who holds it: when it
   attaches (before the replay) and whenever either changes.
7. **Windows that don't hold the size show the real size, never re-wrapped** (in the dashboard;
   VS Code and `afx attach` have limits, below). The terminal is drawn with the PTY's columns
   and rows. If that is bigger than the window, the text is made smaller until both the width
   and the height fit, but not below 60% of the normal size (8 px for the dashboard's 13 px);
   past that floor the terminal scrolls in whichever direction still does not fit. If it is
   smaller, it is drawn at the normal size in the top-left corner. One line above the terminal
   says who sets the size, with the button: *"Sized by Chrome on iPhone (47×53) · Use this
   window's size"*. The line appears only when the real size differs from what this window
   would fit. The line does not count in the window's fit, so showing or hiding it never sends a
   size by itself.
8. **The replay is written at the size it was drawn at.** A window sets its grid to the real
   size first, writes the replay, and only then changes size if it holds. This fixes the second
   cause for every window, the holder included. (When a window then shrinks the terminal, its
   older history re-wraps to the new width, as in any terminal; the app redraws its current
   frame at the new size. One PTY cannot keep wide history unwrapped in a narrow grid.)
9. **Size nudges are the holder's.** Clients today send a size change to make an app redraw:
   the dashboard after the replay, VS Code on connect (#1047) and on refocus (#1052). Only the
   holder sends these. A window that does not hold the size needs no redraw, because its replay
   is Tower's snapshot drawn at the real size. When Tower cannot give a snapshot (the raw-ring
   fallback, logged as a warning), Tower itself makes the app redraw with its repaint nudge
   (#2164), which restores the size it changed from.
10. **It is measurable.** Per terminal: the attached windows, the size each would like, who
    holds the size, who set the current size, how and when. One Tower log line per change.

### Per client

- **Dashboard and Tower page terminal** (one component, desktop and mobile layout): all of the
  rules as written. The line's button works by touch.
- **VS Code:** takes the size on typing, when its terminal becomes the active one while VS Code
  is focused, when VS Code regains focus with it active, and by a command *Codev: Use This
  Window's Size*. When it doesn't hold the size, it shows the real size if that fits its panel
  (VS Code allows a terminal smaller than its panel, never larger), and a status-bar item gives
  the line and the button. **Limit:** if the real size is bigger than the panel, VS Code wraps it,
  until the person takes the size.
- **`afx attach`** (a real terminal window, which cannot shrink its text): takes the size on
  start, on window resize, and when the person types (at most once a second, since its keys go
  straight to the session and Tower does not see them). No line, which would corrupt the app's
  screen. **Leaving:** Tower cannot see an attach leave, so on a clean detach (`Ctrl-\`, the
  session ending) attach tells Tower it is gone. After a crash, its hold lapses 10 minutes after
  its last take (start, resize or typing); until then another window takes the size by rule 2.
  Its direct-to-session fallback (when Tower does not know the session) is unchanged.
- **Render gate:** unchanged. Its mirror follows the applied size, as today (#1482); there are
  now fewer size changes for it to follow. The #2164 repaint nudge restores the size it changed
  from, holder or not. Message delivery writes into the PTY but is not a window, so it never takes the size.

### What Tower and the windows say to each other

Types live in `packages/types/src/websocket.ts` (`ControlMessage`), so server and clients share
them.

From a window to Tower (WebSocket control frames):

- `resize {cols, rows}`: same shape as today, new meaning: "the size this window would fit".
  Applied if the sender holds the size, or if nobody does (rule 3: the sender then holds it).
  Otherwise only recorded.
- `resize` and `take` always carry the size this window's own space would fit, never the grid it
  is drawing (which, for a window that does not hold the size, is the real size).
- `take {cols, rows}` (new): the person is using this window; it becomes the holder and its size
  is applied (rule 2: focus, button, command).
- Typing is seen by Tower itself: a data frame that still has something left after removing
  terminal replies (`terminal-replies.ts`) and mouse reports makes its sender the holder, at the
  size it last sent. So typing works for clients of any version. A window that has sent no size
  yet becomes the holder and the size stays as it is; its first `resize` then applies.
- Sizes must be whole numbers, 2–1000 columns and 1–500 rows. Anything else is ignored and
  logged, and changes nothing.

A window says what it is on the WebSocket URL: `?kind=dashboard` or `?kind=vscode`. Without it,
Tower takes a browser's User-Agent as `dashboard` and anything else as `other`.

From Tower to a window:

- `size {cols, rows, holder, by?}` (new): `holder` is `"you"`, `"other"` or `"none"`; `by` is a
  short label of the holder when it is another window ("Chrome on macOS", "VS Code",
  "afx attach"). Sent before the replay on every attach, and on every change of size or holder.

REST (same auth as the other terminal routes):

- `POST /api/terminals/:id/resize {cols, rows, viewer?, kind?}`: applies the size as today.
  With `viewer`, it takes the size for that caller: `afx attach` passes `kind: "attach"` and an
  id of its own (1–64 of `A–Z a–z 0–9 _ -`), which Tower keeps apart from its own ids (prefixed
  `attach:`), so it can never name a connected window. Without `viewer` (the sdk's
  `resizeTerminal`, an older `afx attach`), it sets the size and nobody holds it afterwards.
- `DELETE /api/terminals/:id/viewers/:viewer` (new): `afx attach` leaving cleanly. If it held the
  size, nobody holds it now; the size is unchanged.
- `GET /api/terminals/:id/viewers` (new, read-only):

```json
{
  "cols": 120, "rows": 40,
  "holder": { "id": "v3", "kind": "dashboard", "label": "Chrome on macOS" },
  "setBy": { "id": "v3", "kind": "dashboard", "label": "Chrome on macOS", "how": "typed" },
  "setAt": "2026-12-10T20:35:50.655Z",
  "viewers": [
    { "id": "v3", "kind": "dashboard", "label": "Chrome on macOS",
      "wants": { "cols": 120, "rows": 40 }, "holds": true }
  ]
}
```

`holder` and `setBy` may be `null`; `wants` is `null` for a window that has sent no size yet
(a hidden one). `setBy` always has `how`; its window fields are absent when no window caused the
change (`left`, `spawned`, `adopted`, `api`, `reapplied`). `how` names the event behind the latest
change:

- a window took the size: `typed`, `focused`, `asked` (button, command, refresh, REST), or
  `unheld` (rule 3);
- `resized`: the holder's own window changed;
- `left`: the holder closed or disconnected; nobody holds, size unchanged;
- `reapplied`: a size that could not be applied earlier was applied (#1482);
- `api`: a REST resize without `viewer`;
- `lapsed`: an `afx attach` hold ran out (10 minutes without a take);
- `spawned`, `adopted`: the size a terminal started with, or the one Tower found on re-attach.

The #2164 repaint nudge is not an event: it changes the size for under a second and restores it,
and windows are not told. If its restore fails, the real size is reported as any change is.

`viewers` lists windows connected through Tower; `afx attach` is not connected through Tower, so
it appears only as `holder` or `setBy`. Viewer ids are made by Tower per connection. Labels are
picked from a fixed list: browser and OS names found in the User-Agent for `dashboard`
("Chrome on macOS", "Safari on iPhone", else "Browser"), "VS Code", "afx attach", or "Window";
never the raw text; no addresses are listed. Clients show
labels as plain text.

Log line, one per event above:
`[terminal-size] <terminalId> 120x40 holder=dashboard "Chrome on macOS" (v3): typed`
(`holder=none` after `left`).

### Mixed versions

- New Tower, old dashboard page or old VS Code extension: its sizes follow rules 1, 3 and 5,
  and typing takes the size. It re-wraps as today when it does not hold the size, and its hidden
  tabs still send a size on reconnect (which takes it only when nobody holds it).
- Old Tower, new dashboard or VS Code: no `size` frame arrives before the replay, so the client
  behaves exactly as today.
- New Tower, old `afx attach`: its start and resize set the size (event `api`), but it does
  not hold it, so another window's report can take it under rule 3.
- Old Tower, new `afx attach`: its resizes apply as today; the extra fields are ignored.

### Restarts, failures and races

- Holders and the window list live in Tower's memory only. A window's record is dropped when its
  connection closes. A Tower restart forgets them all; the size itself is kept by the session and
  adopted by Tower as today (#1482). After a restart nobody holds the size; the first window to
  reconnect takes it (rule 3), and the person's next use of another window moves it there.
- A size Tower cannot apply (the process is not running, a dropped write) stays requested and is
  re-applied later, as today (#1482). Windows are told the size that is real, not the request.
- Two windows taking at once: Tower handles them in arrival order; the last one holds, and both
  are told.
- Any window that can type into a terminal can take its size. That is no new trust: such a
  window can already resize it today.

## Success Criteria

- [ ] With two windows of different sizes on one terminal, the PTY size changes only when a
      window takes it under rules 2–3. Re-fits, reconnects and hidden panes of the window that
      does not hold the size leave the PTY size unchanged (each of the repro's steps rerun).
- [ ] Typing, focusing, and the **Use this window's size** button each make that window the
      holder and apply its size.
- [ ] A window that does not hold the size shows the stand-in app unwrapped at the real size
      (no stacked frames), both when the real size is bigger and when it is smaller than the
      window, with the one line naming the holder; no line when the sizes match.
- [ ] A window opened while the size is another window's writes the replay unwrapped and shows
      it unwrapped while the size is unchanged; after it takes the size, its history re-wraps
      as any terminal's does, with no stacked frames, and the current frame is redrawn whole.
- [ ] A window that does not hold the size sends no size nudges; a window opened while another
      holds the size never shows a blank pane (snapshot replay, or Tower's nudge on fallback);
      the holder's nudges (#1047, #1052) still work.
- [ ] A single window behaves as today: it opens at its own size and follows its own resizes.
- [ ] `GET /api/terminals/:id/viewers` reports both windows, each one's wanted size, the holder,
      and who set the size, how and when; the log has one line per change.
- [ ] VS Code: typing, becoming the active terminal, and the command take the size; a smaller
      real size is shown unwrapped; the status-bar item appears when it does not hold the size.
- [ ] `afx attach`: start, window resize and typing take the size; a clean detach releases it.
- [ ] Mixed versions behave as listed above (old client with new Tower, new client with old Tower).
- [ ] Edges behave as specified: a hidden pane shown again while nobody holds the size takes it;
      typing before a window has sent a size; a size that could not be applied and is
      re-applied; the holder leaving (event `left`, told to every window, logged); `afx attach`
      detaching cleanly and crashing (its hold lapses after 10 minutes); a REST resize without
      `viewer`; out-of-range or non-integer sizes ignored; a REST viewer id that matches a
      connected window's id does not take that window's place.
- [ ] The render gate's mirror still matches the PTY size after every change (#1482 tests pass).
- [ ] Verified in a browser with Playwright on a scratch Tower: two pages of different sizes on
      one terminal running the stand-in; screenshots carry no paths from this machine.

## Constraints

- The issue has no Baked Decisions section.
- One PTY, one size: nothing here gives two windows two sizes.
- The render gate classifies at the PTY's size (#1482, Spec 1313); its behaviour must not change.
- Server and client stay isolated (#1189): shared types go in `codev-types`; the sdk keeps zero
  runtime dependencies.
- VS Code can show a terminal smaller than its panel but not larger (`onDidOverrideDimensions`).
- `afx attach` sends keys straight to the session, past Tower.
- Clients of mixed versions must keep working (VS Code updates separately from Tower).

## Assumptions

- "The window in use" is well approximated by: where the person last typed, focused or asked.
- People rarely type into two windows of one terminal at the same moment.
- Shrinking text to 60% stays readable on the screens in use; below that, scrolling is better.

## Solution Approaches

### Approach 1: The window in use holds the size; the others show the real size (recommended)

The rules above. This is what tmux does by default today (`window-size latest`: "the size of the
client that had the most recent activity"), plus every other window showing the real size
instead of re-wrapping.

- Pros: the window being used is always right-sized; no garbling anywhere a window can draw a
  fixed size; a phone or a background window never squeezes the desktop.
- Cons: changes in Tower and all three clients; a new message type; VS Code and `afx attach`
  cannot shrink a size bigger than their window.
- Risk: medium. Most of it is the dashboard's drawing at a fixed size (see Risks).

### Approach 2: The smallest window wins (tmux's `smallest`)

The size is the smallest of all attached windows.

- Pros: nothing ever wraps, because no window is smaller than the size; no holder to track.
- Cons: a phone, a narrow IDE panel or a forgotten tab shrinks the terminal for every window,
  including the big one the person is working at; that is the owner's setup exactly. Hidden
  windows would still have to be excluded, so the "who is really here" problem remains. tmux
  itself moved its default away from it.
- Not chosen.

### Approach 3: The last resize wins, and the other windows are told and scale

Today's rule, plus rules 6–8 (everyone shown at the real size).

- Pros: ends the garbling with no holder logic in Tower.
- Cons: the size still jumps whenever any window re-fits or reconnects, so the app keeps
  redrawing for a window nobody is using, and the person's window shows it shrunk.
- Not chosen; it is half of Approach 1.

## Open Questions

**Critical:** none.

**Important:** none open.
- *Decided (owner, main-215, 2026-12-10):* a click or tap into a terminal counts as focus and
  takes the size (rule 2), selecting text included; the app may redraw under the selection.

**Nice-to-know:**
- Should the holder survive a Tower restart? Proposed: no (memory only, as above).

## Test Scenarios

1. The repro, rerun: A wide opens and runs the stand-in; B narrow opens: size stays A's; B shows
   it unwrapped and scaled, with the line. A re-fits: applied. B re-fits, reconnects, is hidden
   and reconnects: size unchanged each time.
2. Typing in B, focusing B, and B's button each move the size to B; A then shows B's size at
   normal text size in its corner, with the line.
3. A closes while holding: size unchanged, holder none; B's next reconnect or use takes it.
4. C opens small while A holds: C's replay is unwrapped, no blank pane, no stacked frames; after
   C takes the size, its history re-wraps once and the current frame redraws whole.
5. One window only: opens at its size, follows its resizes, no line ever.
6. A phone-size page opened while the desktop holds: desktop unchanged; the phone shows the
   desktop's size at 60% text with scrolling, and the line; tapping in takes the size.
7. `GET /api/terminals/:id/viewers` after each step matches what happened; one log line per change.
   Edge cases from the success criteria, each as a Tower unit test: shown-again pane, input
   before a size, failed then re-applied size, holder leaving, attach detach and lapse, REST
   resize without `viewer`, bad sizes, colliding REST viewer ids, the snapshot fallback's nudge.
8. Mixed versions: a client without `take`/`size` against the new Tower; the new client against
   a Tower that never sends `size`.
9. VS Code adapter: unit tests for take on input/active/command, override when smaller, status
   item state; `afx attach`: unit tests for take on start, resize and throttled typing.
10. Render gate: the #1482 and #2164 tests unchanged and passing; the mirror's size equals the
    PTY's after every step above.

## Risks and Mitigation

| Risk | Prob. | Impact | Mitigation |
|---|---|---|---|
| Drawing at a fixed size breaks mouse, links or selection in xterm | Med | High | Shrink by font size, not by a CSS transform; Playwright checks a click and a link in a scaled window |
| Typing detection takes on non-key input (mouse moves, replies) | Med | Med | Strip replies and mouse reports before deciding; unit tests per kind |
| Size flips back and forth between two windows in use | Low | Low | Only person actions take it; each flip is one redraw |
| Wrong window takes it after a Tower restart | Med | Low | The person's next use moves it; hidden windows never take it |
| Old clients keep re-wrapping when they don't hold the size | High | Low | Expected until they update; typing still takes the size |

## References

- Issue #2202 (this), #1482 (Tower and the PTY disagreeing on size; the mirror follows the
  applied size), #2164 (repaint nudge), #2119 and #2123 (replay end and repaint), #1047 and
  #1052 (VS Code connect nudge and refocus repaint), #991 (session successor after restart).
- Spec 1313 (render gate and inbox-first delivery), Spec 0085 (WebSocket binary protocol).
- tmux 3.5a manual, `window-size`: `largest | smallest | manual | latest`; default `latest`.
- VS Code API, `Pseudoterminal.onDidOverrideDimensions`.
