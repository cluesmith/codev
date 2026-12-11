# Review: One terminal, several windows: the size belongs to the window in use

## Summary

A terminal open in several windows no longer takes its size from whichever window re-fitted
last. One window holds the size: the one the person types in, clicks into, or asks for. Tower
applies only the holder's fit and tells every window the real size and who holds it. The other
windows draw the real size instead of re-wrapping it. Every window writes the replay at the size
it was drawn at, which fixes a second cause the measurement found. Four plan phases (Tower,
dashboard, VS Code, `afx attach`), each a commit in this one PR, plus a merge of `origin/main`
(PRs 2200 and 2205).

## Spec Compliance

- [x] With two windows of different sizes, the PTY size changes only when a window takes it;
      the other window's re-fits, reconnects and hidden panes leave it unchanged (Phase 1 Tower
      rules; Phase 2 browser half; Playwright suite, steps "B re-fits" and "socket drops").
- [x] Typing, focusing and **Use this window's size** each make that window the holder (typing:
      Phase 1, Tower sees it in every client's data frames; focus and button: Phase 2; Playwright:
      a click → `focused`, the button → `asked`, the phone's focus and key).
- [x] A window that does not hold the size shows the stand-in unwrapped at the real size, bigger
      (shrunk to 8 px, then scrolling) and smaller (normal font, top-left), with the line; no line
      when sizes match (Phase 2; Playwright and the three screenshots).
- [x] A window opened while another holds writes the replay unwrapped (Phase 2; Playwright's
      phone page, one frame, never blank). **Partly:** after a window takes a *narrower* size, the
      stand-in's previous frame stays half-erased above the new one, in every window including the
      holder's. The current frame is whole. See Findings below.
- [x] A window that does not hold the size sends no size nudges; no blank pane (snapshot replay,
      or Tower's `redrawForViewer()` on the raw-ring fallback); the holder's nudges still work
      (Phases 1–3; unit tests in tower-websocket, Terminal.size-holder, terminal-adapter).
- [x] A single window behaves as today (Phase 2; Playwright's first step, unit tests in legacy and
      holder modes).
- [x] `GET /api/terminals/:id/viewers` reports both windows, each one's wanted size, the holder,
      and who set the size, how and when; one `[terminal-size]` log line per change (Phase 1;
      the Playwright suite asserts through this route at every step).
- [x] VS Code: becoming the active terminal, VS Code refocus, and the command take the size; a
      smaller real size is drawn unwrapped; the status-bar item shows when it does not hold the size
      (Phase 3). **Unit tests only:** the IDE is not started on this machine, so this was not
      checked by hand.
- [x] `afx attach`: start, window resize and typing (at most once a second) take the size; a clean
      detach releases it (Phase 4). Run by hand against a scratch Tower in the verify phase, with two
      pages open: all four seen. Not run by hand: the lapse after a window is closed.
- [x] Mixed versions: a client without `take`/`size` against the new Tower (Phase 1, legacy
      socket tests); a new dashboard or VS Code against a Tower that sends no `size` (Phases 2–3,
      legacy mode); an old `afx attach` (no `viewer`) → `api` (Phase 1 REST tests).
- [x] Edges, each a unit test: a hidden pane shown again; typing before a size; a dropped size
      re-applied (`reapplied`); the holder leaving (`left`, told and logged); attach detach and
      lapse after 10 minutes; REST resize without `viewer`; bad sizes ignored or 400; a REST viewer
      id that matches a socket viewer's id cannot replace it (Phases 1 and 4).
- [x] The render gate's mirror matches the PTY size after every change; the #1482, #2164 and
      #2199 tests pass after the merge (Phase 1; merge commit).
- [x] Verified in a browser with Playwright on a scratch Tower (own port, own state and socket
      directories): two pages of different sizes and a phone-size page on one terminal running
      the stand-in; 8 consecutive passing runs; screenshots carry only the terminal (Phase 2).

### Findings to know before reading the code

- **A narrowing leaves part of the previous frame above the new one, in every window.** Narrowing
  re-wraps the old frame into more rows, and an Ink-style app (claude, codex, agy, and the
  stand-in) erases only as many lines as it drew. The holder and the other windows show the same
  screen, row for row, with the newest frame whole. One terminal narrowed by hand shows the same
  thing. The spec's rule 8 allows the history re-wrap. The suite checks "one frame" only where
  nothing narrows, and checks "same screen as the holder" everywhere.
- **VS Code's echo.** Whether VS Code reports an overridden size back through `setDimensions` is
  unverified. The adapter never keeps or sends a size equal to the override it set. The one case
  it misreads: a panel resized to exactly the drawn size while drawing it is not recorded.
- **`afx attach` and a closed terminal window.** Closing the window (SIGHUP) is not a clean
  detach; that hold lapses after 10 minutes, and any window's use takes the size before then.

## Deviations from Plan

- **Phase 1 (Tower):** while a #2164 nudge is in flight, a window that opens is told the size the
  nudge restores to (`settledSize`), not the size of the shrunk row. The nudge's restore half
  became `restoreAfterWiggle()`, shared by `nudgeRepaint()` and the new `redrawForViewer()`.
  `redrawForViewer()` neither needs nor spends the gate's arm. A snapshot that fails with
  `no-mirror` (nothing ever drawn) is not treated as a fallback that needs a redraw. The shared
  types went into `packages/types/src/websocket.ts` (beside `ControlMessage`), not `api.ts`.
  After merging PR 2200, "adopted" is read from the new `options.adopted` instead of
  `mirrorSeed !== undefined`.
- **Phase 2 (dashboard):** the "may this pane fit?" decision lives in `Terminal.tsx`'s layout,
  which `safeFit()` calls (`ScrollController` now takes any `fit()`), not inside `safeFit()`
  itself. Same coverage: ResizeObserver, visibility and refresh never re-fit a window that does
  not hold the size. The size line splits label and size so that on a phone only the label is cut.
  For PR 2172's conversation view, which covers a terminal that keeps its box, `Terminal` takes a
  `covered` prop (added at the architect's request during the PR review).
- **Phase 3 (VS Code):** `take()` does not clear the override itself. The size it sends is
  always the panel's, kept apart from the override, and Tower's answer clears the override. On a
  Tower without `size`, the command sends a plain `resize`. The replay is written at the real size
  when it fits the panel, the holder's included. The panel's size is reported after the last
  chunk. `isTerminalSizePayload()` moved to `codev-types` so both clients use one check.
- **Phase 4 (`afx attach`):** the connection-error exit releases too (the plan named three clean
  paths). `attachResizer` returns `{resize, typed, leave}`, so takes and the release share one
  queue. A REST `kind` other than `attach`, or `kind` without `viewer`, is a 400. A take from
  attach is logged `asked` (the spec puts REST under `asked`), and `resized` when the holding
  run's own window changes. A take by the holding attach at an unchanged size renews the lapse
  silently. `SizeHolder.dispose()` runs from both PtySession cleanup paths.

## Consultation Feedback

Lanes for this project: Codex and Claude (`.codev/config.json` `porch.consultation.models`).
Gemini was not run. Review trial: one round on the spec, one on the plan, no per-phase review,
and the PR round below.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Tower cannot see `afx attach` leave → **Addressed**: a clean-detach release
  (`DELETE /api/terminals/:id/viewers/:viewer`) and a 10-minute lapse (`lapsed`).
- **Concern**: rule 4 contradicted the wire rule ("first resize on a connection") →
  **Addressed**: a `resize` applies whenever nobody holds the size; the notice line does not count
  in a window's fit.
- **Concern**: clearing the holder was not observable → **Addressed**: every event is named,
  told to every window and logged; the #2164 nudge is explicitly not an event.
- **Concern**: typing before any size → **Addressed**: the sender holds, the size stays, its
  first `resize` applies.
- **Concern**: no tests named for lifecycle and failure cases → **Addressed**: a success
  criterion and a test scenario list each one.
- **Concern**: input hardening → **Addressed**: bounded whole-number sizes, a REST viewer-id
  alphabet with an `attach:` prefix, labels from a fixed list shown as plain text.
- **Concern** (optional): cut the viewers endpoint → **Rebutted**: the issue asks for exactly
  this measurement, and the tests read it.

#### Claude (REQUEST_CHANGES)
- **Concern**: a connectionless holder is never released → **Addressed**: as Codex's first
  point; a REST resize without `viewer` leaves nobody holding (`api`).
- **Concern**: success criterion 4 asked for the impossible (wide history in a narrow grid) →
  **Addressed**: reworded; rule 8 says history re-wraps after a shrinking take.
- **Concern**: client repaint nudges would be lost for a non-holder → **Addressed**: rule 9;
  nudges are the holder's, and Tower redraws the app itself on the raw-ring fallback.
- **Concern**: `resize`/`take` must carry the fit, not the grid → **Addressed**.
- **Concern**: contract gaps (`kind`, `wants: null`, `spawned`/`adopted`, the nudge's restore) →
  **Addressed**, each.
- **Concern**: rule 7's numbers → **Addressed**: both axes fit, 60% floor, then scroll.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: textarea `focus` alone misses clicks in a focused terminal and window refocus →
  **Addressed**: pointer-down (capture phase), textarea focus, window focus with the terminal
  active; each tested.
- **Concern**: Tower cannot tell `focused` from `asked` → **Addressed**: `take` carries `reason`.
- **Concern**: `?kind=` vs `?resume=` → **Addressed**: composed with `URLSearchParams`; tested.
- **Concern**: REST 409 `RESIZE_DROPPED` → **Addressed**: 200/404/409 kept and tested.

#### Claude (COMMENT)
- **Concern**: `scrollController.ts` and the `onResize` echo were missing → **Addressed**: the
  echo is removed; sizes go out only from an explicit fit report; re-fits gated.
- **Concern**: the release dies with `process.exit` → **Addressed**: awaited, bounded to 1 s.
- **Concern**: split Phase 1 → **Rebutted**: the architect asked for few shippable steps; the
  pure half changes nothing visible alone. Work inside the step was ordered pure-first instead.
- **Concern**: why the holder lives in `PtySession` → **Addressed** in the plan's summary.
- **Concern**: smaller points (stand-in location, default kind from `Origin`, a take during a
  nudge, `stripTerminalReplies` unchanged) → **Addressed**, each.

### Review Phase (PR, Round 1)

#### Codex (APPROVE)
- No concerns raised. Asked that VS Code and `afx attach` be exercised by hand at verify → **N/A**
  here: `afx attach` is run at verify; VS Code cannot be started on this machine (named above).

#### Claude (APPROVE, five non-blocking findings)
- **Concern**: the WebSocket path lost #1482's "resize dropped" warning; `SizeHolder` ignored
  `session.resize()`'s result → **Addressed**: every size the holder applies goes through
  `SizeHolder.apply()`, which logs `[terminal-size] <id> resize to CxR dropped …: still WxH until
  it is re-applied`; tested on the resize, take, typing and attach paths, mutation-checked.
- **Concern**: `no-mirror` also means a mirror torn down on a session that has drawn, which then
  got raw lines and no redraw from either side → **Addressed**: `attach-replay.ts` marks the
  replay `fallback` (Tower redraws) unless nothing was ever written (`bytesWritten === 0`);
  tested, mutation-checked.
- **Concern**: Refresh at an unchanged size is now a no-op, "a regression" → **Rebutted**: it was
  a no-op before this PR too. On main, Refresh sent a `resize` at the same size, and the kernel
  raises no SIGWINCH for an unchanged size, so the app never redrew; issue 2210's root cause
  reads it from main's code. The follow-up stays issue 2210.
- **Concern**: `by` was unbounded in the shared guard, and VS Code shows it in a status-bar item
  → **Addressed**: `isTerminalSizePayload` rejects a label over 64 characters
  (`TERMINAL_SIZE_LABEL_MAX`); tested in the VS Code adapter suite, mutation-checked.
- **Concern**: VS Code's echo suppression misreads a panel resized to exactly the drawn size →
  **N/A**: already named in this review and the PR body; unverifiable without the IDE.

### Architect's integration review (REQUEST_CHANGES, one finding, and one addition)
- **Finding**: `SizeHolder` compared a new size only with the applied size, so a holder going back
  to the applied size after a dropped resize left the dropped request outstanding; the next
  shellper reconnect re-applied it over the holder's size (#1482's disagreement, which ends in
  messages held forever) → **Addressed**: `PtySession.pendingSize` exposes an outstanding request,
  and on resize, take and attach take the holder's latest size replaces one for another size
  (through `resize()`, so nothing changes on the PTY and no event is recorded). Unit tests per
  path, and a regression test on a real `PtySession`: dropped request, the holder returns, the
  shellper reconnects; the applied size and the gate mirror are the holder's, also when the
  return is itself dropped. Mutation-checked: without it, the real-session test fails.
- **Addition** (from the conversation-view builder's read): a page that covers a terminal while
  it keeps its box was read as seen → **Addressed**: `Terminal` takes `covered` (default false).
  Covered, it sends no size and takes none, to a Tower with holders and to an older one alike;
  uncovered, it reports its fit once (an older Tower is sent the grid once). Three tests,
  mutation-checked four ways.

### Fitting PR 2172 (Spec 2136, the conversation view) and this work together

PR 2172 merged first (67fc70567), with sizing of its own: `Terminal` had a `covered` prop, and Tower
a `resize` flagged `onlyIfChanged`. The architect ruled on 2026-12-11 that the two become one
mechanism, this one.

- **One `covered` prop.** A covered terminal is a window nobody sees: it sends no size and takes
  none, to a Tower with holders and to an older one. `onlyIfChanged` is gone from the page, Tower,
  the types and the fixture. No older Tower needs it: it ignores the flag, and a resize to the size
  a terminal already has raises no SIGWINCH.
- **Tower's redraw waits for a window to be seen.** On the raw-ring fallback Tower redraws the app
  by changing the size and back, for any window attaching. Under Spec 2136 a resize ends the live
  card on every page, which R2.6 says a covered page never causes, and Tower cannot know a terminal
  is covered. Now the redraw is owed to the window and runs when it first reports a size, which an
  unseen window does not do. A size that changes the terminal is itself the redraw. Tested on a real
  `PtySession` with a real live card: three overtaken snapshot attempts, no resize, the card goes on;
  shown, one redraw. With the redraw made immediate again, the card's text stops and the test fails.
- **A change to what R2.6's amendment promised** (accepted by the architect, named to the owner).
  Switching a page to Terminal while another window holds the size no longer resizes it: the page
  draws the held size, with the line and button, until it is used. The page puts no focus in the
  terminal on switching, so switching is not a take. Spec 2136's real-Tower test now ends with the
  viewers report (the second page says what it fits, the first still holds), then uses the second page.
- **A covered window that holds the size keeps holding it**, as a hidden tab does (accepted).
- `resizeCount` stays: the viewers report does not show a shrink-and-restore redraw.
- SC1.3's "resized at most once when shown" does not hold in one rare case: a page that attached
  without a snapshot then also gets the redraw above, which counts as a shrink and a restore.
- The page fixture's fake socket now speaks this protocol (`size`, `take`), so Spec 2136's page
  scenarios run as with a current Tower. A covered terminal there is drawn at Tower's size, so its
  buffer ends with a different number of empty rows once shown; the fixture's screen reading drops
  those rows.

### Dashboard E2E run on the branch (1944520a0)

`dashboard-e2e.yml` runs nightly and on dispatch, so it first ran on this branch here. The three
browsers, both real-Tower suites and the size-holder suite passed. Three Machine Manager page tests
failed, and the fault was this branch's: the dashboard's terminal socket now carries
`?kind=dashboard`, and they compare the socket's URL exactly. Their five expectations now carry it.
A suite that no PR check runs has to be dispatched before a PR is called ready.

After main's agent profiles (PR 2216) were merged in, the same workflow failed on 82b7f606d in
PR 2216's own `spec-2178-profile-labels.test.ts`, fixed here as the architect ruled. The test let a
card's title lose the profile tag's width plus 8 px. The title loses the tag plus the space before
it, and in a monospace font that space is almost 10 px. Reproduced on a Mac in Courier New; no
layout fault. The bound now measures the space, plus 1 px for column rounding, and still fails on a
cell 3 px too wide.

### Implement Phases

No per-phase consultation (review trial). Each new behaviour was mutation-checked by hand
instead: the test fails with its line of code removed.

## Lessons Learned

### What Went Well

- Measuring first. The scratch-Tower repro (two headless pages, an Ink-shaped stand-in, Tower's
  size sampled every 100 ms) turned the issue's proposal into numbers before any design. It also
  found the second cause, the replay written into a grid of another size, which the holder alone
  would not have fixed.
- One holder object on `PtySession` that is the only way a window's size reaches the PTY. It
  made #1482's commit-on-success, #2164's nudge and adoption on re-attach visible to the holder
  without new plumbing, and it merged cleanly with PR 2200's rewrite of the nudge's arm.
- Typing detected by Tower, not the client: old dashboards and old VS Code extensions take the
  size by typing with no update.
- The Playwright suite compares windows to each other ("same screen as the holder") rather than
  to an ideal picture, which kept it true when the stand-in's narrowing artifact appeared.

### Challenges Encountered

- **The narrowing artifact.** The first suite runs failed on "one frame" after A narrowed. It
  was not a bug in this work: any one terminal narrowed under an Ink-style app shows it. Resolved
  by checking "one frame" only where nothing narrows and naming it in the PR.
- **Porch's test check under load.** The full suite took ~16 minutes at load 15–26 with other
  builders' suites running and hit porch's 900 s limit. The architect raised it to 1800 s in
  main's config; issue 2207 carries the permanent change.
- **Node 26 and the web tests.** Node 26's own `localStorage` breaks every web Terminal test
  locally unless `NODE_OPTIONS=--no-experimental-webstorage` is set.
- **A mock missing a field the code now reads.** `Terminal.fit-scroll.test.tsx`'s xterm mock had
  no `options`; ten tests failed until the mock got what a real xterm always has.

### What Would Be Done Differently

- Back up a file before a hand mutation check. One mutation of `pty-session.ts` stayed in place
  because no copy existed, and it was restored by hand before the commit.
- Run `afx attach` by hand on a scratch Tower in Phase 4, not only at verify.

### Methodology Improvements

- The review trial (no per-phase review, one at the PR) worked for a four-phase change with good
  unit and browser coverage. Hand mutation checks did part of the job a per-phase review would
  have done.
- A per-project porch test timeout, or a suite that fits the default under load, would have
  saved two retries (issue 2207).

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, new subsection **"One size, one holder (Spec
  2202)"** under Shellper Process Architecture: the holder's rules, `take`/`size` frames, typing
  detection, how windows that do not hold the size draw, `afx attach`'s take/release/lapse, the
  log line and the viewers route, legacy mode.
- Routed: cold — `arch.md`, replay paragraph: "a connecting terminal must force a redraw" now
  says only the holder nudges, and Tower redraws the app itself on the raw-ring fallback
  (`redrawForViewer`).
- Routed: cold — `arch.md`, "Initial Terminal Dimensions", the REST list, the control-frame list
  and the Tower API table: the viewers routes, the `viewer`/`kind` fields and their 400.
- Not hot: the holder is subsystem detail for terminal clients, not a fact every builder needs
  before deciding. `arch-critical.md` is at its cap, and nothing in it is weaker than this.

## Lessons Learned Updates

- Routed: cold — Testing — an Ink-style app (erase the lines it drew, redraw in place) leaves
  part of its previous frame above the new one after any narrowing, in every window; test
  multi-window terminal rendering by comparing windows to each other, and assert "one frame"
  only where nothing narrows.
- Routed: cold — Debugging and Root Cause Analysis — a measured repro of the obvious cause (last
  resize wins) found a second, independent one (the replay written into a grid of another size);
  measure before designing, even when the cause looks settled.
- Routed: cold — Testing — under Node 26, the web package's vitest needs
  `NODE_OPTIONS=--no-experimental-webstorage` locally.
- Not hot: each is narrow to terminal rendering or one local toolchain; the hot file already
  carries "build a minimal repro".

## Flaky Tests

Pre-existing, unrelated to this change, left running and reported to the architect and on issue
2076:

- `packages/codev/src/agent-farm/__tests__/bugfix-1267-launch-loop.test.ts` › "the switch to
  fresh is sticky…": timed out at the 5000 ms default in the full suite at load ~15–20; 7/7
  alone.
- `packages/codev/src/agent-farm/__tests__/bugfix-2118-local-install.test.ts`: two cases timed
  out at the 5000 ms default in porch's Phase 1 run under load; 6/6 alone (9.7 s).

Neither failed in Phase 4's porch run.

- `packages/codev/src/agent-farm/__tests__/bugfix-2161-body-refusal.e2e.test.ts`: failed once, in
  CI on 1944520a0, its setup getting 401 from Tower ("opening a shell: 401"); passes on main.
  Likely cause, not reproduced: `startTower()` (`helpers/tower-test-utils.ts`) picks a free port
  and only then binds it, while two other files do the same, so the test can reach another file's
  Tower, whose key differs. The file ended after 329 ms, less than a Tower's start takes.

## Follow-up Items

- Issue 2210 — Refresh cannot make the app redraw when the window's size already equals the
  terminal's. Decided by the architect: a bugfix after this PR, on the holder code and
  `PtySession.redrawForViewer()`.
- VS Code by hand: whether VS Code echoes an override through `setDimensions`; the status-bar
  item and command in a real IDE. Needs someone who runs the IDE.
- `afx attach` under SIGHUP (terminal window closed): could release on SIGHUP instead of lapsing.
