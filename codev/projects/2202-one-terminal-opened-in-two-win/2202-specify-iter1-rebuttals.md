# Spec 2202, iteration 1: answers to the reviews

Both reviewers asked for changes. I agree with every point and changed the spec for each; none
is rebutted. The "working tree changed" warning on the Claude lane was my own edits for the Codex
points, made while that lane was still running.

## Codex (REQUEST_CHANGES)

1. **`afx attach` cannot be seen leaving.** Agreed. Added a clean-detach release
   (`DELETE /api/terminals/:id/viewers/:viewer`), and a lapse: an attach hold ends 10 minutes
   after its last take (start, resize, typing), event `lapsed`. Until then any window takes the
   size by rule 2.
2. **Rule 4 vs. the wire rule.** Agreed. Dropped the "first resize on a connection" special case:
   a `resize` now applies whenever nobody holds the size (rule 3 reworded: opening, reconnecting,
   or being shown again). Also stated that the one-line notice does not count in a window's fit,
   so showing it never sends a size by itself.
3. **Holder-clearing observability.** Agreed. `how` now names every event: `typed`, `focused`,
   `asked`, `unheld`, `resized`, `left`, `reapplied`, `api`, `lapsed`, `spawned`, `adopted`. Each
   one is told to every window and logged (`holder=none` after `left`). The #2164 nudge is
   explicitly not an event (under a second, restored); a failed restore is reported like any
   change.
4. **Typing before any size.** Agreed. The sender becomes the holder, the size stays as it is,
   and its first `resize` then applies.
5. **Tests for lifecycle and failure cases.** Agreed. Added a success criterion and a test
   scenario listing each: shown-again pane, input before a size, failed then re-applied size,
   holder leaving, attach detach and lapse, REST without `viewer`, bad sizes, colliding ids,
   snapshot-fallback nudge.
6. **Security hardening.** Agreed. Sizes must be whole numbers, 2–1000 columns and 1–500 rows,
   else ignored and logged. REST viewer ids are 1–64 of `A–Z a–z 0–9 _ -` and kept apart from
   Tower's own (prefixed `attach:`). Labels are picked from a fixed list, never raw User-Agent
   text, and shown as plain text.
7. **Optional: cut the viewers endpoint.** Kept: the issue asks for exactly this measurement
   (attached windows, each one's requested size, who set the size and when), and the tests
   read it.

## Claude (REQUEST_CHANGES)

1. **A connectionless holder is never released.** Agreed; same fix as Codex 1 (release plus a
   10-minute lapse). For callers without a `viewer` (the sdk's `resizeTerminal`, an older
   `afx attach`), a REST resize now sets the size and leaves nobody holding it (event `api`), so
   there is no ghost holder. Mixed-versions note updated to match.
2. **Criterion 4 asked for the impossible.** Agreed. Reworded: the replay is written and shown
   unwrapped while the size is unchanged; after the window shrinks the terminal, history
   re-wraps as in any terminal, with no stacked frames, and the current frame is redrawn whole.
   Rule 8 now says so.
3. **Client repaint nudges would be dropped for a non-holder.** Agreed, and this was a real gap.
   New rule 9: size nudges (dashboard after the replay, VS Code #1047 and #1052) are sent only
   by the holder. A non-holder needs no redraw because its replay is Tower's snapshot drawn at
   the real size; when Tower can't give a snapshot (the raw-ring fallback), Tower itself nudges
   the app (#2164), restoring the size it changed from. Added a success criterion: no blank pane
   for a window opened while another holds the size, and the holder's nudges still work.
4. **`resize`/`take` carry the fit, not the grid.** Agreed; one sentence added to the contract.
5. **Contract gaps.** All agreed:
   - `kind` comes from `?kind=dashboard|vscode` on the WebSocket URL; without it, a browser
     User-Agent counts as `dashboard` and anything else as `other` (label "Window").
   - `wants` is `null` for a window that has sent no size yet.
   - Typing before a size: as Codex 4.
   - `spawned` and `adopted` are the events for a terminal's starting size and the size Tower
     finds on re-attach; `setBy` carries no window fields for events no window caused.
   - The #2164 nudge "restores the size it changed from, holder or not".
6. **Rule 7 numbers.** Agreed. Text shrinks until both width and height fit, floor 60% (8 px for
   the dashboard's 13 px); past the floor it scrolls in whichever direction still does not fit.

Also from Claude's "could be cut": dropped `attachedAt` and `lastInputAt` from the viewers
report, since nothing reads them; kept `setAt` (the issue asks "when").
