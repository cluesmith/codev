# bugfix-2203 — Terminal toolbar: remove the "Option-drag to select" hint

## Investigate (2026-12-10)

**Reproduced.** On unchanged code, `reconnect-and-osc52.spec.ts`'s "tracks the mouse" check passes in
Chromium: once the fake PTY writes `\x1b[?1002h` the toolbar reads "Option-drag to select" left of
the refresh button. The jsdom test `Terminal.osc52.test.tsx` passes the same way.

**Where it comes from** (all added by #2149, in PR #2187, bugfix-2179):
- `apps/web/src/components/Terminal.tsx`: a `selectHint` state, a `term.onWriteParsed` watcher that
  sets it from `term.modes.mouseTrackingMode` (its only purpose is that state), its
  `trackingDisposable.dispose()` in cleanup, and the `selectHint` prop on `TerminalControls`, which
  renders `<span className="terminal-select-hint">`.
- `apps/web/src/components/terminal.css`: the `.terminal-select-hint` rule.

**Stays:** `macOptionClickForcesSelection: true` (Option-drag selects), and `selectKey` /
`nativeSelectKey`, which still feeds `handleOsc52` for the refused-copy note in `osc52.ts`.

**Docs:** neither `codev/` nor `codev-skeleton/` (nor `docs/`, READMEs, CHANGELOGs) mentions the
toolbar hint; the #2149 commits touched no docs. So the issue's docs item changes nothing.

**Scope:** a few dozen lines of deletion plus test updates. Fits BUGFIX.

## Fix (2026-12-10)

- `Terminal.tsx`: removed the `selectHint` state and prop, the `.terminal-select-hint` span, the
  `onWriteParsed` mouse-tracking watcher and its dispose. `terminal.css`: removed its rule.
  `macOptionClickForcesSelection: true` and `selectKey` (for the refused-copy note) stay. Nothing
  touched near the sizing code (spir-2202 reworks that).
- Tests: the jsdom test and the Chromium check now expect no hint once tracking is on (the Chromium
  check waits for xterm 5.5.0's `enable-mouse-events` class, so the write is known parsed) and an
  empty toolbar text. Run against the old `Terminal.tsx`/`terminal.css`, both fail (the span is
  found); with the fix, both pass. All 8 checks in `reconnect-and-osc52.spec.ts` pass.
- Screenshot: `codev/reviews/bugfix-2203/bugfix-2203-no-select-hint.png`.
- A fresh worktree needs the workspace packages built before `apps/web`'s suite imports cleanly
  (types, sdk, artifact-canvas): 17 files failed to import until then, with no test failing.
- The architect's brief arrived mid-fix: hold builds and full suites while the 1-minute load is
  above 30. Load read 40, so I stopped the rebuild and suite run and am waiting for it to drop.

## PR (2026-12-10)

- PR #2205 opened (Problem / Root cause / Fix / Testing, screenshot linked from the commit).
- CMAP iter 1: codex = COMMENT, claude = APPROVE. Both named a stale `terminal.css` comment that
  still mentioned the toolbar hint: fixed. Claude's nit: the empty-toolbar assertion couples the
  tests to a future text-bearing `toolbarExtra`; added a comment saying the intent (no hint under
  any class name; neither test passes `toolbarExtra`). Codex's other note: the body says
  `## Testing` where the template says `## Test Plan`; kept, as the architect asked for
  Problem / Root cause / Fix / Testing. Comment-only changes, so no second CMAP round; the two
  touched test files rerun and pass (6 jsdom, 8 Chromium).
- The "repository moved" warnings in both lanes were my own porch commit recording the PR
  (status.yaml only); the "working tree changed" one was my CSS comment fix.

## Gate and merge (2026-12-10)

- All 11 CI checks green on 43b50a5; architect notified; `pr` gate requested.
- The architect relayed the owner's approval of the `pr` gate for PR #2205 (ruling main-218,
  22:10:47 UTC: approve and merge). Branch was not behind origin/main. Recorded with
  `porch approve`, then merged the head porch's merge task named, with a merge commit, once its
  checks were green and `codev check pr` said CLEAR.
