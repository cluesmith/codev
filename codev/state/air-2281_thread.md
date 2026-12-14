# air-2281: remove the terminal's Esc, Tab, Ctrl, Cmd row

## Start (2026-12-14)

The owner's request, relayed in the issue and confirmed by the architect: the whole bottom bar of the
terminal goes; TerminalControls, the size line and the notices stay. The dropped-keys notice keeps
counting typed keys; only the bar's part of it goes. Branch from main at 7868e6171.

## What exists only for the row

- `VirtualKeyboard.tsx` (the row, its own `sendRawKey`, the `ModifierState` type) and its one use in
  `Terminal.tsx`, behind `isMobile` (the only reason `Terminal` read the width media query).
- In `Terminal.tsx`: `modifierRef` (sticky Ctrl/Cmd), `foreignInputRef` and `handleVirtualKeySent`
  (the row's keys bypassed `onData`, so they told the IME bridge by hand), and the sticky-modifier
  block in `onData`.
- In `imeInput.ts`: `noteSwallowedEdit()`, called only by that block (a soft-keyboard letter the
  sticky modifier ate). `noteForeignInput()` stays: `onData` calls it for every non-bridge input.
- Its styles in `terminal.css`, and comments in `terminal.css`, `AgentPane.tsx`, `imeInput.ts` and
  arch.md that named the row.

## Hardware Ctrl and Cmd: checked before removing

The sticky block ran only when `modifierRef.ctrl` or `.cmd` was set, and only the row's buttons set
them. A hardware Ctrl+letter is turned into its control character by xterm's own keydown handling
before `onData`; Cmd+C/V (Ctrl+Shift+C/V off a Mac) and Shift+Enter go through the terminal's
`attachCustomKeyEventHandler`, which never read the modifier state. So nothing a hardware keyboard
does passes through what is removed.

## Tests

- Deleted: `VirtualKeyboard.test.tsx`, the unit test of the swallowed edit, and the three unit tests of
  the sticky Ctrl/Cmd through the soft keyboard.
- Same tests, the key sent another way (as xterm sends a hardware key): the IME tests of Esc/Tab
  passing through, backspace after a Tab, a dropped key not counting as input; the dropped-keys
  test on a phone; the browser test of dropped keys on a phone (`page.keyboard.press('Escape')`).
- New: on a phone no row of keys is drawn; on an iPad with a hardware keyboard Ctrl-C, Ctrl-Z, Esc and
  Tab reach the PTY as themselves and the letter after Ctrl-C goes as itself; Ctrl-C mid soft-keyboard
  typing sends ^C.
- Tower e2e: the phone-keyboard suite (#2253) checked the row stayed in sight; it now checks the
  terminal reaches its pane's bottom with no keyboard, and the terminal's window (not the row) in sight
  under a copy's banner. The machine-shell suite's check that the row showed at phone width is gone.
- Browser, apps/web: a new test that a hardware keyboard on a touch device sends Ctrl-C, Ctrl-Z, Esc and
  Tab as themselves, with no Ctrl button on the page (main draws the row at 390 px, so that check
  would fail there; not run against main).

## Verified (2026-12-14)

- `npm run build` passes; apps/web `check-types` clean; web unit suite 111 files, 1926 passed, 1 skipped.
- apps/web browser specs `ime-replace` and `replay-and-dropped-keys`, both projects: 36 passed, then the new test 2 passed.
- The phone-keyboard Tower suite (bugfix-2253) on a scratch Tower (own port, own state and socket
  dirs, Machine Manager off): 4 passed. Screenshots at 390 px, keyboard down and up, dashboard shell
  tab and landing-page machine shell: `codev/reviews/air-2281/`. The terminal reaches the screen's
  bottom; with the keyboard up the prompt sits right on it. Before: `codev/reviews/bugfix-2253/after-dashboard-terminal-390.png`.
- Not run here: the machine-shell suite (Spec 2225; my change there is one deleted assertion), left to
  the dashboard browser suite in CI. Nothing left running from the scratch Tower or the fixture server.

## PR (2026-12-14)

- Merged origin/main (porch-only changes, no overlap with apps/web). PR #2283 opened, the review in its body.
- CMAP: claude APPROVE (no defects; three comments left ragged by the cut, now rewrapped; screenshot
  links now pinned to commits; the jsdom Ctrl test guards only `onData`, the browser test covers
  xterm's own translation; a phone with no hardware keyboard has no Esc/Tab/Ctrl, as the issue asks).
  codex REQUEST_CHANGES on one item only: the dashboard browser suite had not finished. No code findings.
- Dashboard browser suite dispatched on the branch. The first run, still queued, was cancelled when the
  rewrap moved the head, and dispatched again on the new head: run 49232590766.
- Run 49232590766 on e1c7fa7ec: every step green (Playwright 60, decisions 60, peers 53, Machine
  Manager 96, conversation 121 + 16, every-browser scenarios 308). One flaky, passed on retry:
  spec-823-builder-attribution "N=3", a route handler's fetch after its page closed; unrelated, named
  in the PR. The first watch of the run dropped on a GitHub TLS timeout, not a test failure.
- Firing the pr gate. Stopping there.

## Gate and merge (2026-12-14)

- The human approved the pr gate (relayed by the architect, 09:06 UTC). `porch approve 2281 pr` run.
- Merge on the architect's instruction: once `codev check pr 2283` is CLEAR on porch's final head,
  `gh pr merge --merge --admin --match-head-commit <that head>` (porch's own merge is refused by the
  review-required rule). No squash, no branch deletion.
