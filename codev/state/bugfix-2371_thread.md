# bugfix-2371 thread

Issue #2371: a fullscreen page opened at `?tab=<agent>&fullscreen=1&view=conversation` while the
conversation view's setting is off stays on the terminal when the setting is turned on.

## Investigate (2026-12-15)

- Read `AgentPane.tsx`: the "turned off for every agent" effect runs on every render where
  `setting.value === 'off'`, the first value the page reads included, and calls `setOpening(undefined)`.
  `opening` (from `opensOn`, the address's `view=conversation`) is gone before the setting is ever on,
  so turning it on has nothing to open on. Matches the architect's reading in the issue.
- The existing unit test `with the setting off: the terminal, no view, no notice, and nothing written`
  asserted the reported behaviour in its last step ("Turned on later, the tab stays on its terminal").
  That step is the bug; it is replaced by the two cases the issue names.
- Worktree had no `node_modules`: `pnpm install --frozen-lockfile --offline`.
- Failing tests written first (`App.fullscreen.test.tsx`), before any fix: "off at load, then on"
  fails waiting for the conversation; "on, off, on" passes (the #2226 guard, unchanged).
- A second path through the same effect: a tab whose remembered choice is `conversation`, the setting
  off at load (turned off on another device while no page here had the tab). The effect resets the
  remembered choice through `setMode('terminal')`, which also clears `opening`. A third case covers it
  and fails before the fix too. Same cause, not a different one: no need to stop and ask.
- Scope: one effect in `AgentPane.tsx` and its comments. Only `App.tsx`'s fullscreen branch passes
  `opensOn`; the ordinary layouts, the Machine Manager's pane and Stuck sessions pass none, so
  `opening` is always undefined there and the change cannot reach them.

## Fix (2026-12-15)

- `AgentPane.tsx`: a `seenOn` ref is set when the pane sees the setting `on`; the off-effect drops
  `opening` only then. Its reset of a remembered `conversation` now goes through `choose` (writes the
  remembered choice, leaves `opening` alone); `setMode`, the person's flip, still clears both.
- Unit: the three cases in `App.fullscreen.test.tsx` pass with the fix (two failed without it);
  neighbours `AgentPane`, `App.agent-pane-off`, `App.fullscreen-reload`, `MachineManagerPane`,
  `machine/StuckSession` all pass (147 tests in the six files). `tsc` clean for src and tests.
- Browser: `issue-2354-fullscreen.test.ts` with the new #2371 case, run alone on a trial Tower (the
  conversation config: own ports, scratch agent-farm, socket and HOME dirs). With the fix 12/12 pass,
  phone and desktop. With main's `AgentPane.tsx` built in its place, the #2371 case fails on both
  (`.cv-view` never appears after the setting is turned on): the reported bug, seen in a real browser.
  Fix restored byte-identical and rebuilt.

## PR (2026-12-15)

- Whole package suite on the architect's go: porch checks green (build, tests). PR #2377 opened.
- CMAP: codex APPROVE (HIGH, no issues); claude APPROVE (HIGH), two minors:
  1. `mode` now stays `conversation` while the setting is off on such a page, so the control's
     problem mark can show without the person asking, if the setting is unreadable or a write
     failed. Kept: the control's contract is to mark what keeps a tab from the conversation it was
     asked for, and the address asked. Said in the PR body; no code change.
  2. "off at load, on, off, on" without a flip was unpinned: added that case to
     `App.fullscreen.test.tsx` (19/19 pass).

## Gate and merge (2026-12-15)

- Gate head 7172404e2: Tests, CLI Integration Tests and Dashboard E2E (dispatched on it) all green on
  their first run.
- `pr` approved by the owner (relayed by the architect, 21:29 UTC); `porch approve` run here.
- Merge follows porch's merge task, on the head carrying porch's final record and this entry, once
  `codev check pr 2377` reports CLEAR. Nothing in code changed after the gate.
