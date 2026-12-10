---
approved: 2026-12-10
validated: [codex, claude]
---

# Plan: One terminal, several windows: the size belongs to the window in use

**Specification**: [codev/specs/2202-one-terminal-opened-in-two-win.md](../specs/2202-one-terminal-opened-in-two-win.md)

## Executive Summary

The spec's Approach 1: one window holds a terminal's size (the one the person types in, clicks
into, or asks for); every window is told the real size and the holder; windows that don't hold
it draw at the real size. Four steps, each shippable alone and tested in the step that builds it:

1. **Tower** keeps one holder per terminal, applies only its sizes, tells every window, and
   reports it all on a new read-only endpoint and in its log. Old clients already benefit:
   background re-fits and reconnects stop moving the size, and typing takes it.
2. **Dashboard and Tower page** (one component) draw at the real size when they don't hold it,
   take it when used, send nothing while hidden, and write the replay at the size it was drawn at.
3. **VS Code** takes the size when used and shows a smaller real size unwrapped.
4. **`afx attach`** takes the size on start, resize and typing, and lets go of it on detach.

Every step is a commit in one PR. No per-step review (review trial); one review at the PR.

**Where the holder lives.** One `SizeHolder` per `PtySession`. It has to sit there: it gates
`PtySession.resize()` and must see the size change for reasons no window caused (adoption,
re-assert after a dropped resize). Tower-only knowledge stays out of the terminal layer: Tower
derives a window's kind and label and hands them in as plain strings. A session made outside
Tower (tests, `pty-manager`'s unused server) gets a holder nobody feeds, which costs nothing.

Two moving neighbours, both open PRs touching the same files: PR 2200 (#2199) rewrites how the
#2164 repaint nudge is armed in `pty-session.ts`; PR 2172 (Spec 2136) adds a `covered` state to
`Terminal.tsx`. Step 1 starts from main with PR 2200 in it if it has merged, and touches the nudge
only through a new method beside it (below), never its arm. Step 2 treats `covered` as hidden if
PR 2172 has merged by then, and otherwise leaves a single "hidden" check it plugs into.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "tower_holder", "title": "Tower: one size holder per terminal, told to every window and measured"},
    {"id": "dashboard", "title": "Dashboard and Tower page: draw at the real size, take it when used"},
    {"id": "vscode", "title": "VS Code: take the size when used, show a smaller real size"},
    {"id": "attach", "title": "afx attach: take the size on start, resize and typing; release on detach"}
  ]
}
```

## Phase Breakdown

### Phase 1: Tower: one size holder per terminal, told to every window and measured

**Dependencies**: None

#### Objective

Tower decides whose size applies (spec rules 1, 3, 5, 6, 10 and the Tower half of 2 and 9),
says so to every window, and makes it measurable. Shippable alone: with today's clients, a
background re-fit, reconnect or hidden tab no longer moves the size once a window holds it, and
typing takes it.

#### Files to Create / Modify

- `packages/types/src/websocket.ts`: `ControlMessage.type` gains `'take'` and `'size'`; new
  `TerminalSizePayload` (`cols`, `rows`, `holder: 'you' | 'other' | 'none'`, `by?`),
  `TerminalTakePayload` (`cols`, `rows`, `reason: 'focused' | 'asked'`; a missing or unknown
  reason counts as `asked`, so the report and log can tell a click from the button) and
  `TerminalViewerKind` (`'dashboard' | 'vscode' | 'attach' | 'other'`).
- `packages/types/src/api.ts`: `TerminalViewersReport` (the spec's JSON) and `TerminalSizeEvent`
  (`typed | focused | asked | unheld | resized | left | reapplied | api | lapsed | spawned | adopted`).
- `packages/codev/src/terminal/size-holder.ts` (new): the holder for one session. Pure logic:
  viewers (id, kind, label, wants), holder, `setBy`/`setAt`; `attach`, `detach`, `report`
  (a `resize`), `take`, `input`, `apiResize`; bounds (whole numbers, 2–1000 × 1–500); emits one
  change event per spec event. It applies sizes only through `PtySession.resize()`, so #1482's
  commit-on-success is untouched, and reports the size Tower has, not the one asked for.
- `packages/codev/src/terminal/viewer-label.ts` (new): kind + User-Agent → a label from the fixed
  list ("Chrome on macOS", "Safari on iPhone", "Browser", "VS Code", "afx attach", "Window").
- `packages/codev/src/terminal/terminal-replies.ts`: `isPersonInput(data)`: true when something
  is left after `stripTerminalReplies` and a new `stripMouseReports` (SGR `ESC[<…M/m`, X10
  `ESC[M`+3 bytes, urxvt `ESC[…M`). Signal only, as the file's existing contract says.
  `stripTerminalReplies` itself is unchanged, so the gate's input signal (#1473) is untouched.
- `packages/codev/src/terminal/pty-session.ts`: owns one `SizeHolder`; emits a `geometry` event
  when its applied size changes for a reason no window caused (adoption on attach → `adopted`,
  re-assert of an outstanding request → `reapplied`, a failed nudge restore), never during a
  nudge in flight; new `redrawForViewer()`: the nudge's shrink-and-restore step for a window
  whose replay could not be a snapshot, sharing the nudge's in-flight guard but not its arm
  (PR 2200's arm stays the gate's alone).
- `packages/codev/src/terminal/attach-replay.ts`: the result says when the snapshot failed and
  raw lines were sent instead (`fallback: true`), distinct from the normal-buffer delta resume.
- `packages/codev/src/agent-farm/servers/tower-websocket.ts`: read `?kind=`; without it, a
  browser User-Agent (one with an `Origin` header, as the file already tells browsers apart)
  counts as `dashboard` and anything else as `other`; register the connection as a viewer; send `size` before the replay; route `resize` → `report`, `take` →
  `take`, data frames → `input` when `isPersonInput`; push `size` to each viewer on every change;
  detach on close/error (`left` if it held); on `fallback`, call `session.redrawForViewer()`;
  one `[terminal-size]` log line per event.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `GET /api/terminals/:id/viewers`;
  `POST /api/terminals/:id/resize` without `viewer` → `api` (size set, nobody holds), with
  out-of-range or non-integer sizes → 400. Its existing answers stay: 200 with the terminal's
  info when applied, 404 for an unknown terminal, 409 `RESIZE_DROPPED` when the process did not
  take it (#1482). `GET /api/terminals/:id` unchanged.
- Not touched: `pty-manager.ts`'s own WebSocket server and REST handler (`attachWebSocket`,
  `handleRequest`) have no production caller (only tests); Tower uses `tower-websocket.ts` and
  `tower-routes.ts`, which call `resizeSession` only for REST, now through the holder.

#### Deliverables

- [ ] The types, the holder, the label list, `isPersonInput`, the `geometry` event,
      `redrawForViewer`, the WebSocket and REST wiring, the log line.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] A window's `resize` applies only if it holds the size or nobody does; otherwise it is
      recorded as `wants`. `take` and typing (keys, paste; not replies, not mouse reports) make
      the sender the holder. Typing before any size: holder changes, size stays.
- [ ] Every attach gets `size` before its replay; every event reaches every viewer with the
      right `holder` (`you`/`other`/`none`) and is logged once.
- [ ] Holder closes → `left`, nobody holds, size unchanged; its quick reconnect takes it back.
- [ ] REST resize without `viewer` → `api`, nobody holds. Bad sizes: ignored on the socket,
      400 on REST, logged. 404 and 409 `RESIZE_DROPPED` answered exactly as today.
- [ ] `take` with `reason: 'focused'` is recorded and logged as `focused`; with `'asked'`,
      missing or unknown, as `asked`.
- [ ] `GET /api/terminals/:id/viewers` matches the spec's shape (`wants` null before a size).
- [ ] A clientless legacy socket (no `kind`, no `take`) follows rules 1, 3, 5 and typing.
- [ ] Snapshot fallback → one shrink-and-restore redraw; the gate's nudge arm unchanged.
- [ ] #1482 and #2164 tests (as on main at the time) pass unchanged; build and unit tests pass.

#### Test Plan

- `packages/codev/src/terminal/__tests__/size-holder.test.ts` (new): every rule and event on a
  fake session whose `resize()` can be told to drop: rules 1, 3, 5; take; input before a size;
  failed then re-applied size (`reapplied`); `adopted`; `api`; two takes in one tick (last wins);
  bounds; `wants` null; take reasons; event-per-change count.
- `packages/codev/src/terminal/__tests__/terminal-replies.test.ts`: `isPersonInput` false for
  each reply shape and mouse-report encoding, true for keys, arrows, paste text, and a key mixed
  with a reply.
- `packages/codev/src/terminal/__tests__/viewer-label.test.ts` (new): known UAs, unknown UA,
  over-long UA (label stays from the list), each kind.
- `packages/codev/src/agent-farm/__tests__/tower-websocket.test.ts` (extended, same mocks):
  `size` precedes the replay; two sockets on one session through each rule; a legacy socket;
  `kind` parsing and its default from `Origin`; `take` reasons in the log; close → `left` pushed
  to the other socket; fallback → `redrawForViewer` once.
- `packages/codev/src/agent-farm/__tests__/tower-routes.test.ts` (extended): viewers route shape
  and 404; REST resize `api` and 400; the existing 200/404/409 `RESIZE_DROPPED` cases still pass
  and a 409 leaves the holder state unchanged.
- `packages/codev/src/terminal/__tests__/pty-session-resize.test.ts` and
  `pty-session-repaint-nudge.test.ts` (extended): `geometry` events for adoption and re-assert,
  none during a nudge; `redrawForViewer` restores the size and leaves the arm as it was; a
  `take` arriving while a nudge is in flight ends at the taker's size (the nudge restores to the
  requested size, which the take has just set).

Order of work inside the step: the pure parts first (types, `size-holder.ts`, labels,
`isPersonInput`, with their tests), then the wiring. One commit; the step is not split because
the pure half alone changes nothing anyone can see.

### Phase 2: Dashboard and Tower page: draw at the real size, take it when used

**Dependencies**: Phase 1

#### Objective

The browser half of the spec (rules 2, 4, 7, 8, 9) in `Terminal.tsx`, used by the dashboard, its
mobile layout and the Tower page's Machine Manager pane. After this step the owner's case is
fixed: no stacked frames in any browser window.

#### Files to Create / Modify

- `apps/web/src/lib/terminal-sizing.ts` (new, pure): from the pane's size, the 13 px cell size
  and the real size → the font size (both axes fit, floor 60% = 8 px), whether each axis
  scrolls, and the size this pane would fit at the normal font (what `resize`/`take` carry).
- `apps/web/src/lib/scrollController.ts`: `safeFit()` (and `endReplay()`, which calls it) fits
  only when told it may (holder, or legacy mode); otherwise it leaves the grid alone. Every
  caller goes through it: the pre-replay measure, `debouncedFit` (ResizeObserver,
  `visibilitychange`), the refresh button.
- `apps/web/src/components/Terminal.tsx`:
  - `kind=dashboard` on the socket URL, composed with `resume=` through `URLSearchParams`, so a
    reconnect carries both.
  - Holds a `size` state from Tower. No `size` before `replay-complete` → old Tower → today's
    behaviour unchanged (legacy mode).
  - Holder: fits as today and reports its fit. Not holder: the grid is the real size, drawn at
    the computed font size, scrolling past the floor; never re-fitted to the pane. FitAddon is
    bypassed for a non-holder (at a shrunk font it no longer gives the pane's fit); the sizing
    helper gives the fit at the normal font.
  - The `term.onResize` → `resize` send is removed: the grid now changes for reasons that are
    not this pane's fit (Tower's size, the replay). Sizes go to Tower only from an explicit
    "report my fit" call, made when the pane's fit changes, when shown, and after the replay.
  - Replay: grid set to the real size before the replay is written; then the pane reports its
    fit (visible only).
  - Sends `take` with `reason: 'focused'` on a pointer-down in the terminal (click, tap, the
    start of a selection, in the capture phase so xterm's own handlers cannot hide it), on the
    textarea's `focus`, and on the window's `focus` when `document.activeElement` is this
    terminal's textarea (returning to the window does not re-fire the element's own focus in
    every browser). With `reason: 'asked'` on the line's button and the refresh button. No size
    nudges unless holder.
  - Hidden (zero-size pane, `document.hidden`, and PR 2172's `covered` if merged): sends no
    `resize`/`take`; reports its fit once when shown again.
  - The fit is measured on the pane including the line, so showing the line sends nothing.
- `apps/web/src/components/SizeLine.tsx` (new): the one line, plain text ("Sized by … (W×H)" or
  "This terminal is W×H"), a button "Use this window's size"; shown only when the real size
  differs from the pane's fit; touch-sized on mobile.
- `apps/web/src/components/terminal.css`: the line, the scaled/scrolling grid.
- `packages/codev/playwright.config.ts`: export `SIZE_HOLDER_SUITE` and add it to `testIgnore`.
- `packages/codev/playwright.decisions.config.ts`: add `SIZE_HOLDER_SUITE` to `testMatch` (its
  scratch Tower, own port and directories; it then runs in the nightly `dashboard-e2e.yml` step
  that already runs this config).
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2202-size-holder.test.ts` (new) and
  `packages/codev/src/agent-farm/__tests__/helpers/inkish-stand-in.mjs` (new, beside the other
  stubs, outside Playwright's `testDir`): the spec's repro as a suite. The stand-in is the Ink-shaped full-screen app from the spec's measurement (no real
  agent is launched).

#### Deliverables

- [ ] Sizing helper, Terminal changes, the line, CSS, the Playwright suite and stand-in.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] Spec criteria 1–5 hold in a real browser: two pages of different sizes on one terminal;
      the non-holder shows the stand-in unwrapped (bigger real size: shrunk, scrolling past
      8 px; smaller: normal size, top-left) with the line naming the holder; no line when sizes
      match; focus/tap, typing and the button take the size; hidden panes and reconnects of the
      non-holder do not; a window opened while another holds writes its replay unwrapped and
      never shows a blank pane; a single window behaves as today.
- [ ] Mouse click, text selection and a link work in a shrunk view.
- [ ] Against a Tower that sends no `size`, the component behaves exactly as today.
- [ ] Screenshots from the suite carry no paths from this machine; build and unit tests pass.

#### Test Plan

- `apps/web/__tests__/terminal-sizing.test.ts` (new): font size and scroll per axis for bigger,
  smaller and equal real sizes; the floor; the fit at normal font while drawn smaller.
- `apps/web/__tests__/Terminal.size-holder.test.tsx` (new, the existing xterm/socket mocks):
  legacy mode; grid follows `size` when not holding; replay written after the grid is set;
  a non-holder's grid change sends nothing (no `onResize` echo) and is never re-fitted
  (ResizeObserver, visibility, refresh); `take` reasons on pointer-down in an already-focused
  terminal, textarea focus, window focus with and without the terminal active, button,
  refresh; nothing sent while hidden; one report when shown; no nudge when not holding; the
  line's text and visibility; the reconnect URL carries both `kind` and `resume`.
- `apps/web/__tests__/scrollController.test.ts` (extended): `safeFit()` does
  nothing when fitting is not allowed.
- Existing `Terminal.*.test.tsx` files keep passing (replay-complete, reconnect, fit-scroll).
- `spec-2202-size-holder.test.ts` on a scratch Tower (`playwright.decisions.config.ts`:
  `TOWER_TEST_PORT` not 4100, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` set, a `mkdtemp`
  workspace removed afterwards, its shells closed): pages A (1400 px) and B (700 px), plus a
  phone-size page; each step of the spec's repro and test scenarios 1–6, asserting Tower's size
  through `/api/terminals/:id/viewers`, the screens' text (no stacked frames: one top border),
  a click and a selection in the shrunk page, and screenshots.
- After the suite: check for stray processes from this worktree, as after any terminal test.

### Phase 3: VS Code: take the size when used, show a smaller real size

**Dependencies**: Phase 1

#### Objective

The VS Code half of the spec: take on becoming the active terminal while VS Code is focused, on
VS Code regaining focus with it active, and by command (typing is Tower's, from Phase 1); show a
smaller real size unwrapped; a status-bar item for the line and the button.

#### Files to Create / Modify

- `apps/vscode/src/terminal-adapter.ts`: `?kind=vscode`; handle `size`; keep the panel's own
  size separately from any override; holder → report `setDimensions` as today; not holder →
  `onDidOverrideDimensions` with the real size when it fits the panel, `undefined` otherwise;
  `take()` (clears the override first, so the size sent is the panel's); connect nudge (#1047)
  and refocus nudge (#1052) only when holder; no `size` before `replay-complete` → today's
  behaviour.
- `apps/vscode/src/terminal-manager.ts`: `takeSizeForActive()`; the status-bar state for the
  active Codev terminal.
- `apps/vscode/src/extension.ts`: call `takeSizeForActive()` from the existing
  `onDidChangeActiveTerminal` (when the window is focused) and `onDidChangeWindowState` (rising
  edge) handlers; register the command and the status-bar item.
- `apps/vscode/package.json`: contribute the command *Codev: Use This Window's Size*.

#### Deliverables

- [ ] Adapter, manager, extension wiring, command contribution.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] Becoming active and refocus send `take` (`focused`), the command sends `take`
      (`asked`), each with the panel's size.
- [ ] A smaller real size is overridden in; a bigger one is not (VS Code's limit), and the
      status-bar item shows while not holding and the sizes differ.
- [ ] Nudges only when holding; against a Tower without `size`, behaviour as today.
- [ ] Extension type-check and unit tests pass.

#### Test Plan

- `apps/vscode/src/__tests__/terminal-adapter.test.ts` (extended): `kind` in the URL; `size`
  handling; override fired/cleared; panel size kept apart from the override; `take()`; nudges
  gated; legacy mode.
- `apps/vscode/src/__tests__/terminal-manager.test.ts` (extended): active-terminal take and the
  status-bar state.
- Not checked by hand: builders do not start the IDE on this machine (architect, 2026-12-10).
  Whether VS Code calls `setDimensions` while an override is active stays unverified; the adapter
  is written not to rely on it either way. The PR names this as NOT checked, with what the
  adapter's unit tests do cover.

### Phase 4: afx attach: take the size on start, resize and typing; release on detach

**Dependencies**: Phase 1

#### Objective

`afx attach` (and `afx manager attach`, which shares `attachTerminal`) takes the size as a
holder Tower can name, and Tower lets go of it on a clean detach or after 10 minutes without a
take.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/commands/attach.ts`: an id per attach run
  (`<pid>-<random>`); `resizeThroughTower` sends `{cols, rows, viewer, kind: "attach"}`; a take
  on typing at most once a second; a new `release?: () => Promise<void>` option beside
  `resize`, built with it by `attach` and `managerAttach`, sending
  `DELETE /api/terminals/:id/viewers/:viewer`. Every clean exit path (`Ctrl-\`, the session's
  `exit`, the connection's `close`) awaits it, bounded to 1 second so a dead Tower cannot delay
  the detach, before the existing synchronous `process.exit`. Skipped when attach has fallen
  back to resizing the session directly (no viewer was ever registered).
- `packages/codev/src/agent-farm/commands/manager.ts`: pass the same `release` for
  `afx manager attach`.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: REST resize with `viewer`/`kind` →
  a take by `attach:<viewer>` (id 1–64 of `A–Z a–z 0–9 _ -`, else 400); the `DELETE` route.
- `packages/codev/src/terminal/size-holder.ts`: connectionless holders (`attach:` ids, never
  equal to a socket viewer's), `release`, and the lapse (10 minutes after the last take; one
  unref'd timer per attach holder; event `lapsed`).

#### Deliverables

- [ ] Attach client changes, the REST additions, the lapse.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] Start, resize and typing take the size; typing sends at most one take a second.
- [ ] Clean detach → `left`; no detach → `lapsed` after 10 minutes; another window can take it
      any time before.
- [ ] A REST viewer id can never replace a connected window; a bad id → 400.
- [ ] Old attach (no `viewer`) → `api` (Phase 1); build and unit tests pass.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/attach.test.ts` and `spec-2041-attach-resize.test.ts`
  (extended): body fields; throttled typing take; the release awaited before exit on each clean
  path; a release that hangs is cut off at 1 second; no release after the direct fallback.
- `packages/codev/src/terminal/__tests__/size-holder.test.ts` (extended): attach take, release,
  lapse with fake timers, colliding ids.
- `packages/codev/src/agent-farm/__tests__/tower-routes.test.ts` (extended): resize with
  `viewer`, bad id, DELETE.

## Risks and Mitigation

| Risk | Prob. | Impact | Mitigation |
|---|---|---|---|
| Drawing smaller breaks mouse, selection or links | Med | High | Shrink by xterm font size, not a CSS transform; Phase 2's browser test clicks, selects and follows a link |
| PR 2200 or 2172 lands mid-way and conflicts | High | Med | Touch the nudge only through a new method; one "hidden" check for `covered`; rebase before each phase |
| Typing detection counts mouse or replies | Med | Med | `isPersonInput` table tests per encoding |
| VS Code reports the overridden size as its own | Med | Low | Keep the panel size apart; clear the override before a take; not checked by hand (named in the PR) |
| Old Tower plus new client misreads the order | Low | Med | Legacy mode keyed on no `size` before `replay-complete`; tested in web and VS Code |
| A test touches the live Tower or home | Low | High | Only the scratch-Tower config; no real agent; stray-process check after |

## Platform check

Terminals are platform code: the on-demand Windows workflow is dispatched on the PR's final head
(`gh workflow run windows.yml --ref builder/spir-2202 -f purpose='…' -f suites=true`) and the run
is linked in the PR. `origin/main` is merged before step 1 if PR 2200 has landed, and again
before the PR.

## Documentation Updates

- `codev/resources/arch.md` (review phase): the terminal-size section — one holder per terminal,
  the `size`/`take` frames, the viewers route, the replay-at-real-size rule, and that client
  size nudges are the holder's (replacing the "a connecting terminal must force a redraw" text).
- `codev/resources/arch-critical.md` / `lessons-critical.md`: routed by tier in the review.
- No skeleton change: nothing in `codev-skeleton/` describes terminal sizing.
