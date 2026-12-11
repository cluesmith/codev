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
