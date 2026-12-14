# bugfix-2253 thread — phone keyboard hides the line being typed

## Investigation (2026-12-13)

How: a trial Tower (own port, scratch agent-farm and shellper folders, Machine Manager off) running this
worktree's build, driven by the installed Chromium at 390×844 with touch. The keyboard is simulated:
`visualViewport.height` shortened by 300 px, `offsetTop` set to 0 (no pan), 150 (half) or 300 (full
pan), then `resize` and `scroll` dispatched. The conversation view was driven in apps/web's pane fixture
(real AgentPane, Terminal and view over the stub Tower), the same way.

### From simulation

| Place | Result |
|---|---|
| Terminal, dashboard (shell tab) | **Fails.** Keyboard up, no pan: the cursor's line (784–799) and the key row (806–844) are under a keyboard whose top is at 544. Half pan: still under. Full pan: shown, header panned away. After `clear` (cursor on the top row) the line shows but the key row is under the keyboard. Rows unchanged (51 → 51): nothing reacts at all. |
| Terminal, landing page (machine shell in the Machine Manager's pane) | **Fails**, identically. The Machine Manager's own terminal is the same AgentPane/Terminal in the same pane. |
| Conversation view (fixture) | Passes with no pan, half pan, full pan, an 80 px toolbar, a six-line box, and switching back from the terminal. **Fails** rotated to landscape with the keyboard up and the box grown: the box (122–268) and Send under a keyboard whose top is at 190 — the box grows to six rows whatever room the view has. Switched to the terminal: the terminal's case above. |
| Attention tab, both pages | **Fails** for a box with less than a keyboard's height of list below it (the last card's comment box and Submit on the dashboard; the opened card's on the landing page): with the list scrolled to its very end it is still under the keyboard — the list's scroll range ends under it. Boxes higher in the list can be scrolled up. The Ask box above the comment box was shown in this layout. |

### From documentation and the code (not simulated)

- The dashboard sizes `.app`, `.mobile-wrapper`, `.mobile-layout` (nested in the wrapper) and
  `.fullscreen-terminal` with `100vh`. CSS Values 4 defines `vh` as the *large* viewport (toolbar
  retracted), while `html, body, #root` are `100%` with `overflow: hidden`: with a phone browser's toolbar
  shown, the page's bottom (the terminal's last rows and the key row) is cut off even with no keyboard.
  Desktop Chromium has no retracting toolbar, so this cannot be simulated here. The landing page uses
  `100dvh` and is not affected. (A copy's banner over the nested `100vh` looked like another overflow
  from the code; simulated, it is not: the wrapper is a flex column and the layout shrinks.)
- Safari on iOS, and Chrome on Android since 108 (`resizes-visual` default), shrink only the visual
  viewport for the keyboard; the layout viewport and viewport units do not change (Chrome's "viewport
  resize behavior" post; MDN VisualViewport). So neither page shrinks: the keyboard covers its bottom.
- What the browser does on its own (not documented in the pages read; widely observed): it pans the
  visual viewport to bring the focused field into view when it is focused. That is the "sometimes": the
  terminal's focused field is xterm's hidden textarea at the cursor, so the pan can reveal the cursor's
  line but not the key row under it, nor a card's Submit under its comment box, and nothing re-pans when
  the layout changes under an open keyboard (output moving the cursor, switching tab or view, rotating).
- `interactive-widget=resizes-content` is Chrome's; nothing read says WebKit supports it, and it would
  resize the terminal's grid.
- xterm's hidden textarea inherits 13 px. The repo already sets the conversation box to 16 px because
  "Safari zooms the page into a box with smaller text"; a zoomed page is another way the line ends up out
  of view. Not simulated. (I first wrote that the Attention boxes are 13 px too: wrong. That is their
  desktop size; `workspace-views` already makes them 16 px under 768 px wide, for the same reason. The
  phone-width run measured 16 px before any change. Corrected to the architect on 2026-12-13.)

### Root cause

Nothing but the conversation view follows the visual viewport, and the conversation view does it for
itself only. Each other place a person types sits in a page sized to the layout viewport (`100vh`,
`100dvh`), which the keyboard overlays, so its bottom is under the keyboard unless the browser happens
to pan to it.

## Fix (approved by the architect, 2026-12-13)

One mechanism, at the cause: the page ends where the person can see.

- `apps/web/src/lib/visibleArea.ts` reads the visual viewport and writes `--keyboard-inset` on `<html>`:
  how much of the layout viewport's bottom is not seen (keyboard, toolbar), less what the browser
  panned. 0 while pinch-zoomed. Installed once per page: the dashboard (`main.tsx`) and the landing
  page through the Machine Manager's pane bundle (`pane/main.tsx`), so every place on both pages gets it.
- Each page's root is `calc(100% - var(--keyboard-inset, 0px))` tall: `.app`, `.mobile-wrapper`,
  `.fullscreen-terminal` on the dashboard (the nested `.mobile-layout` is now `flex: 1` inside the
  wrapper instead of a second `100vh`); `body` on the landing page.
  `100%` instead of `100vh` also fixes the toolbar case.
- When the inset changes, the focused field and its form's submit control are scrolled into view within
  their scroll containers (`scrollIntoView({block: 'nearest'})`): the Attention list now ends above
  the keyboard, so its last card's comment box and Submit can be shown.
- The terminal is **never resized** for the keyboard. Resizing makes the agent redraw its whole screen
  on every open and close, and because the phone holds the PTY size while it is typed in (Spec 2202),
  it would resize the agent for every other window too. Instead the grid keeps its box, which extends
  the keyboard's height below a clipping window (`.terminal-keyboard-window`), and
  `lib/keyboardWindow.ts` scrolls that window so the cursor's line is at its foot (only when the grid is
  at its live end; reading back through history is left alone). The key row sits under the window, above
  the keyboard. Keyboard gone: the window is the grid's height, scroll 0, exactly as before.
- The conversation view's own inset (`useKeyboardInset`, Spec 2141 phase 5) is removed: with the page
  ending above the keyboard, the view already does. Its box's growth is capped by the room the view has
  (`max-height: max(36px, 35cqh)` with `.cv-view` a size container), which fixes landscape in the
  fixture. On the real dashboard it was not enough: at 844 px wide the dashboard is in its desktop
  layout, whose header and tab bar take 74 px of the 190 left, so the view had 116 px for a 58 px header,
  a 28 px state line and a 61 px input row (found by the real-Tower run of the shared scenario, which
  failed with the box ending at 213). So a view too short for its parts now scrolls
  (`overflow-y: auto`), and the input row is `position: sticky; bottom: 0`: the box and Send stay at
  the view's foot, over the state line, even with the view scrolled up to its header. Any view with
  room never overflows, so nothing changes there. The scenario checks a 250 px keyboard with the view
  scrolled to its top; it fails without the sticky rule (box ending at 166, visible to 140).
- xterm's hidden textarea is 16 px on touch (`pointer: coarse`), so Safari does not zoom into it. It is
  invisible, so nothing on screen changes.

Not done: `interactive-widget` (Chrome only, and it would resize the grid).

## Tests

- `packages/codev/src/agent-farm/__tests__/e2e/bugfix-2253-keyboard.test.ts`, through
  `playwright.decisions.config.ts` (throwaway Tower): the dashboard terminal and the landing machine
  shell at pans 0, 150 and 300, cleared and refilled with the keyboard up, rows and Tower's size
  unchanged, the layout back to the pixel afterwards; the key row under a copy's banner with the
  keyboard up; the Attention Ask and comment boxes with their buttons on both pages. All four failed on
  the unfixed build, each at the assertion naming its bug (the banner case: in sight with no keyboard,
  under it with one).
- `apps/web/playwright/conversation/input.scenarios.ts`: SC2.18 now checks the page's inset; a new
  landscape scenario with the box grown to six lines.
- `apps/web/__tests__/keyboardInset.test.ts`: the inset (pans, zoom guard, rounding) and the window's scroll.
- The 19 unit-test xterm mocks now return disposables from `onResize` and have `onCursorMove`, as real
  xterm does.

## Later findings (2026-12-13)

- A box that shrank under lines already typed (typed upright, phone turned) showed its first lines, the
  caret's out of sight. When the layout changes under an open keyboard, a focused text box with its caret
  at the end is now scrolled to its end (`keepFocusedFieldInView`). On the real dashboard this case does
  not arise: at 844 px wide it swaps the phone layout for the desktop one, remounting the view, so the
  box loses focus and a phone's keyboard closes with it (seen on the real-Tower run: focus on `body`).
  It applies where the box lives through the turn: a tablet's dashboard, the landing page's pane, the
  fixture. The scenario checks it where the box kept focus, and otherwise asserts the layout swap is why.
- The Attention boxes were already 16 px at phone width (`workspace-views`, under 768 px): my first
  reading (13 px) was the desktop size. No change there, so no before/after; the architect was told.
- WebKit: both Playwright copies here expect WebKit 2272; the cache holds 2287, so running it would need
  a download. Not run locally. The dispatched `dashboard-e2e` runs the conversation scenarios
  (SC2.18 and the landscape one included) in Firefox and WebKit.
- Local unit tests under Node 26 need `NODE_OPTIONS=--no-webstorage` (Node's own web storage hides
  jsdom's); with it all 1895 pass.

## Verification (head 676336e91, Chromium, local)

- `apps/web` vitest (`NODE_OPTIONS=--no-webstorage`): 110 files, 1895 passed, 1 skipped.
- `apps/web` Playwright, project chromium: 119 passed.
- `packages/codev` `playwright.decisions.config.ts bugfix-2253-keyboard` (throwaway Tower, port and
  state/socket dirs of its own): 4 passed. On the unfixed build all four failed.
- `packages/codev` `playwright.conversation.config.ts spec-2141-input`: the whole suite before the
  sticky change (44 passed, 1 failed: the landscape case, which led to it); after, landscape and SC2.18
  pass.
- The conversation scenarios on the unfixed source (fix reverse-applied as a patch in the working tree,
  then re-applied): landscape fails (box to 268, visible to 190).

Screenshots, phone width with the simulated keyboard, before and after: `codev/reviews/bugfix-2253/`.

## PR #2255 and review (2026-12-13)

- CMAP round 1: codex REQUEST_CHANGES, only because the final-head browser run was not yet linked; no
  code issues. claude APPROVE, with non-blocking notes:
  - the terminal could still be resized if the keyboard were taller than the terminal's whole area: the
    window can't go below zero. No phone size tried comes close; stated as a known limit in the PR;
  - the landing page's inset depends on the pane script loading; noted, not duplicated inline;
  - the size container's other effects: the CSS comment now says them (`d70917d6e`);
  - the 35% cap also applies to short desktop panes: intended.
- `dashboard-e2e`, dispatched: green on `4a19e5fea` (run 49171515706) and on `d70917d6e` (run
  49172211311). The conversation scenarios ran in Chromium, Firefox and WebKit (272 passed); the keyboard
  suite in the Decisions step (60 passed, 1 skipped, not mine).
- Flaky, pre-existing, left running and named in the PR: `spec-823-builder-attribution.test.ts:193`
  (flaky on main too) and `spec-2045-machine-view.test.ts:1545` (new with #2250). Both are a
  `route.fetch()` in flight as the page closes, after their checks passed. Not touched: bugfix-2252 is
  in a Machine Manager browser test file.
- A slip on my side: the first `pr-create` read the body from a wrong path and opened the PR with an empty
  body; set right away with `gh pr edit --body-file`.
- CMAP round 2 (after the run was linked): codex APPROVE, no issues.

## Approved and merged (2026-12-13)

- The human approved the `pr` gate (relayed by the architect at 23:55 UTC); I ran `porch approve`, and porch
  wrote its final record. Merged as a merge commit with `gh pr merge --admin --match-head-commit`, on the
  architect's word: the review-required rule refuses porch's merge. The head differs from the approved
  one only in porch's records and this thread. No install: that is a separate word.

## Not merged: SC2.18 failed once in CI after approval (2026-12-14)

- On head `ec016f6` (approved code plus porch's record and the thread), the PR check "Web Terminal
  Browser Tests" failed SC2.18 once: the newest conversation item ended 199 px under the visible area
  with the keyboard up. It had passed on the four earlier heads, which have the same code. I held the
  merge and told the architect. The architect: reproduce; if confirmed, fix with a test, run the
  reviewers, dispatch the browser suite, and send the commit for the architect's read before any merge.
- Reproduced locally: 1 in 40, then 3 in 120 repeats of SC2.18 with 4 workers. ScrollKeeper's decisions,
  dumped on a failure: the entries' update pins the list (scrollTop 702, height 670), which queues a
  scroll event; in the next frame the keyboard shrinks the list to 370; that frame's scroll event
  measures against the new height and saves "not at the bottom"; the resize observer, run right after,
  trusts it and does not pin.
- Mine: the old per-view hook re-rendered the view, so ScrollKeeper re-pinned in `componentDidUpdate` from
  a fresh measurement. The CSS-only inset leaves only the resize observer. On a phone this is the
  keyboard opening within a frame of a reply's update arriving.
- Fix: the observer judges "at the bottom" also against the height the list had before this resize.
  `__tests__/conversation/ScrollKeeper.resize.test.tsx` plays the frame's order (scroll event, then the
  resize observation). Without the fix the list stays at 702, not 1002; with it, all 3 pass, including a
  reader who scrolled up, who stays where they were. SC2.18 with the fix: 120 of 120.

## Main merged in; SC2.2 in Firefox is main's (issue 2256)

- PR 2254 merged, so I merged main (`e6bcd5942`). Local, all green: apps/web vitest 1900 passed; apps/web
  Playwright chromium 120; the keyboard e2e 4; the Machine Manager page suites that 2254 changed 35; the
  real-Tower landscape and SC2.18 cases 2.
- The browser suite on `e6bcd5942` ([run 49185826338](https://github.com/cluesmith/codev/actions/runs/49185826338))
  passed every step but one test: SC2.2 in Firefox (a draft typed just before a reload is gone after
  it), 4 of 4 tries. SC2.18 and the landscape case passed in all three browsers. Same Firefox build (1511)
  and runner image as the four earlier green runs, where SC2.2 Firefox passed first time.
- Neither my diff nor 2254's touches drafts, storage or unloading. Locally, the Firefox build already in
  the cache (1522; Playwright pins 1511) fails SC2.2 on every version of the code, main before 2254
  included: there, a probe at the top of the box's flush handler never ran on Playwright's reload. So it
  is no stand-in for CI and settled nothing.
- The architect asked for a comparison, not a re-run: the same suite on `builder/air-2257` at
  `02e1780c1` (main after 2254, no conversation-view change), [run 49190275048](https://github.com/cluesmith/codev/actions/runs/49190275048).
  SC2.2 in Firefox failed there too (first try; passed on the retry). So it is main's: issue 2256,
  being fixed by air-2260. Named in the PR as the one known failure. On the architect's go for
  `b53fbadc2` and that comparison, the merge goes ahead once `codev check pr 2255` is CLEAR.

