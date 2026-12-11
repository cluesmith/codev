# Plan 2202, iteration 1: answers to the reviews

Codex asked for changes; Claude commented. Every point is taken into the plan except Claude's
suggestion to split step 1, answered below.

## Codex (REQUEST_CHANGES)

1. **The textarea's `focus` alone doesn't carry the click/focus rule.** Agreed. Step 2 now takes
   the size on a pointer-down in the terminal (capture phase, so a click or the start of a
   selection in an already-focused terminal counts), on the textarea's `focus`, and on the
   window's `focus` when `document.activeElement` is this terminal's textarea. Each has a test.
2. **Tower can't tell `focused` from `asked`.** Agreed. `take` carries `reason: 'focused' |
   'asked'` (`TerminalTakePayload` in `codev-types`); a missing or unknown reason counts as
   `asked`. Step 1 tests the report and the log for both; step 3 sends `focused` for becoming
   active and refocus, `asked` for the command. This adds one field to the spec's `take`
   contract and changes nothing else in it.
3. **`?kind=` vs. `?resume=`.** Agreed. The URL is composed with `URLSearchParams`; a test checks
   a reconnect URL carries both.
4. **REST 409 `RESIZE_DROPPED`.** Agreed. Step 1 names the existing answers (200, 404, 409) as
   kept and tests them, plus that a 409 leaves the holder state unchanged.
5. **Nothing to cut.** Agreed; the manual VS Code check stays.

## Claude (COMMENT)

1. **`scrollController.ts` and the `onResize` echo.** Agreed, the biggest gap. Step 2 now lists
   `scrollController.ts`: `safeFit()` fits only for a holder or in legacy mode, which covers
   every caller (pre-replay measure, ResizeObserver, visibility, refresh, `endReplay`). The
   `term.onResize` → `resize` send is removed; sizes go to Tower only from an explicit "report my
   fit" call. FitAddon is bypassed for a non-holder, whose fit comes from the sizing helper at
   the normal font. Tests for each.
2. **REST 404/409.** Same as Codex 4.
3. **The release dies with `process.exit`.** Agreed. Step 4 adds a `release` option beside
   `resize`, built by `attach` and `managerAttach` (`manager.ts` added to the files), awaited on
   every clean exit path with a 1-second bound, skipped after the direct-to-session fallback.
   Tests for each, including a hanging release.
4. **Split step 1.** Not taken. The architect asked for few steps, each shippable and testable
   by itself; the pure half (types, holder, labels, `isPersonInput`) is testable but changes
   nothing anyone can see until it is wired. The plan instead orders the work inside the step:
   pure parts and their tests first, then the wiring, one commit.
5. **Why the holder sits in `PtySession`.** Agreed it needs saying; the Executive Summary now
   does: it gates `PtySession.resize()` and must see adoption and re-assert; Tower derives kinds
   and labels and passes them in as plain strings; a session nobody feeds costs nothing.
6. **Smaller points**, all taken:
   - The stand-in moves to `__tests__/helpers/inkish-stand-in.mjs`, beside the other stubs and
     outside Playwright's `testDir`.
   - The default kind lives in `tower-websocket.ts`: without `?kind=`, a socket with an `Origin`
     header (how that file already tells browsers apart) is `dashboard`, else `other`; tested.
   - Refocus no longer depends on the element's `focus` re-firing (Codex 1).
   - A test for a `take` arriving while the #2164 nudge is in flight: it ends at the taker's
     size, since the nudge restores to the requested size, which the take has just set.
   - `kind` with `resume` (Codex 3).
   - `stripTerminalReplies` is stated unchanged, so #1473's input signal is untouched.
