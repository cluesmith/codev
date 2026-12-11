# air-2229 thread

## 2026-12-11 — implement

Issue #2229: the launch tag (PR #2228's `launchTag`) shows as the icon of the program the agent
runs; `afx status` prints nothing for an unrecorded agent.

Decisions:
- The open question is settled by the architect's comment on the issue: an icon only where a tag
  shows today (a named profile, a one-off, an unreadable record). Unrecorded and default: nothing.
- The rule is one function in the sdk: `launchTag` now returns a `LaunchTag` (`icon`, `iconLabel`)
  from the harness the record names, which `LaunchLabel` now carries. `launchProgram(harness)`
  matches names as `detectHarnessFromCommand` and the mailbox rule do: claude → Claude Code,
  codex → Codex, gemini/agy/antigravity → Gemini, anything else → a generic icon named by its harness.
- One React component, `LaunchIcon` in workspace-views, draws it for the builder rows (dashboard
  and VS Code's Work webview) and, exported, for the dashboard's architect tabs and toolbar.
- Shapes are drawn here, generic, no vendor artwork (architect's instruction): Claude Code a
  terminal prompt, Codex an open book, Gemini the twins' sign, other a hexagon, unreadable a
  warning triangle in the waiting colour.
- The icon's accessible name and title: `<Program> (profile <profile> · <harness>)`; for an
  unreadable record, why. That joins the issue's "full text" and the architect's "program's name".
- The VS Code tree keeps the profile's name in the row description: a description is text only,
  and the row's icon slot is its state. Same `launchTag` rule, so no drift in which rows are tagged.
- `afx status`: an unrecorded agent's Profile cell is empty; the architect lines drop the gap.
  Docs in both trees (agent-farm.md, the afx skill) say "nothing" instead of `unrecorded`.

Verification so far:
- e2e `spec-2178-profile-labels` (peers config: fresh Tower on its own port, its own state,
  socket and home folders, removed at teardown): rewritten for icons, 9/9 pass. It adds one case per
  program at 390×844 and 1440×900, which takes the screenshots the architect asked for. A phone's
  architect terminal has no toolbar extras (as since Spec 2178), so the phone has no toolbar icon;
  its builder rows carry the icons.
- Observed, not changed: at 390 px the builder table is wider than the screen with no tag at all
  (the Open button is clipped). Pre-existing; which column a phone drops is a layout call.
- The local web suite: 173 terminal/storage tests fail under this machine's Node, whose built-in
  `localStorage` shadows jsdom's; with `--no-experimental-webstorage` all 1555 pass. Not this change.
- porch's tests check caught the afx skill edit: regenerated `shipped-skill-hashes.ts`.
- porch checks passed (build, codev tests). Merged origin/main (#2227) at the architect's ask:
  clean, no conflict with this work.

## 2026-12-11 — the owner's ruling: every recorded agent

RULED main-241 "every" (relayed by the architect): the icon shows on every agent with a launch
record, the workspace default included; unrecorded still shows nothing.
- `launchTag` no longer returns null for `default`. A default naming no harness gets the generic
  hexagon, called `Unnamed program (profile default · (none named))`: its program is not known,
  and the icon does not guess (Tower drives such a command with the Claude harness, which is how it
  talks to it, not what it is).
- The VS Code tree has no icon to show, so its word comes from a new sdk `launchWord`, which still
  never writes `default` or `unrecorded` (#2226's removal stands there): my call, reported.
- Tests and the e2e suite updated (default tabs as wide as a named profile's on the same program;
  unrecorded as narrow as an older Tower's); screenshots regenerated with default agents in tabs,
  toolbar and builder rows, at 390×844 and 1440×900. 9/9 e2e, all unit suites pass.

## 2026-12-11 — gate approved

Head 4b13134: 12 checks green, codev check pr CLEAR, dashboard-e2e.yml success (run 48880750791).
The architect looked at the screenshots and kept both calls (hexagon for a default naming no
harness; no `default` word in the VS Code tree), and relayed the go the owner's word covers
(RULED main-241: every). `porch approve 2229 pr` run; merge follows porch's merge task.
