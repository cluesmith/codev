# bugfix-2214 thread

Issue #2214: a message held because a panel is open in the agent's app should say so, and say how
to close it.

## 2026-12-10 investigate

Setup: worktree had no node_modules; `pnpm install --offline --frozen-lockfile` (local store,
nothing downloaded), then built types, core and sdk for vitest. No Tower, live or scratch, touched.

Reproduced in-process: an agy-shaped task-list panel fed to a headless terminal (alternate
buffer, bold `>` transcript echoes on rows 1 and 4, full-width list rows in one colour, a short
count line, a bold hint line, cursor on the last row at column 1: the shape of #2199's masked
record) classifies `busy:no-composer-marker` under the agy profile. What each surface says today:

- Tower log (`formatLivenessWarning`): "recognized app, but its composer was not found on screen;
  its classifier profile has likely drifted (check for a TUI update)".
- Owner notice (`formatOwnerNoticeBody`): "CANNOT VERIFY … a drifted TUI profile, a torn frame …
  'afx interrupt <id>' clears a stuck composer".
- `afx inbox show`: "no composer marker on screen at all (a boot/wrapper screen, a drifted app
  profile …)", remedy: open the terminal so it redraws.
- `afx status`: "a stuck composer may be starving delivery … afx interrupt <id>".
- `afx machine agents`: not under "Needs a person" (only recognised Claude Code dialogs are
  served `needs-input` by Tower).

Root cause: the gate's `no-composer-marker` detail covers several screens (boot/wrapper screen,
drifted profile, torn replay, and an app showing its own panel in place of the input row), and
every surface words it as the defect class. Nothing separates "the app is showing something
other than its input row" from "the profile no longer reads the app".

Plan for the fix (the issue's four points):
- One detector in render-gate: the gate finds no composer, the viewport is not blank, and no row
  is an input-row candidate (marker text on the cursor row for a cursor-anchored profile, any
  marker text otherwise). An input row that is there but fails only its colour or weight (agy
  1.5's re-theme, #2015) keeps the drift wording. No panel is recognised by name; no anchor added.
- The settle is the existing liveness threshold: the drainer's per-agent not-clean streak at or
  past 10 checks. Read live on each request, never stored, so the wording goes when the input row
  comes back or the hold ends.
- One sdk constant words it; every surface calls it. `busy:no-composer-marker` stays the reason.
- Tower sends no key; the redraw nudge is untouched.
- Surfaces: liveness log line (also when the app is idle: a panel needs a person whether or not
  the app is producing), owner notice, `afx inbox` (a flag on `/api/inbox` rows), `afx status`
  (a flag on `heldReasons`), `afx machine agents` (served `needs-input`, screen id carried by the
  peer read as the recognised dialogs' ids are).

Scope: roughly 300-400 lines with tests across sdk, types, render-gate, delivery/wiring, routes and
three CLI commands. At the top of BUGFIX's guideline, but the fix is prescribed in the issue.
