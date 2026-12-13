# aspir-2245 thread: Machine Manager pane gets the conversation view

## 2026-12-12 — Specify

- Read the pane (`MachineManagerPane` renders a bare `Terminal`), `AgentPane`, the conversation
  server (workspace-only lookup and routes) and Spec 2141's line channel.
- Finding 1: from the landing page the view's relative URLs land on a root `/api/conversation/…`
  that does not exist; the Machine Manager's terminal is (by design) in no workspace's registry,
  so every lookup misses it.
- Finding 2: the Machine Manager reports no lifecycle (no reporter on its launch, no identity kind),
  so Stop (enabled only while `working`), the live card and `/clear` following would not work.
- Told the architect both, and that the issue's "no button with the setting off" conflicts with
  #2226 / baked decision 1. Architect's answers (23:57 UTC): yes to a `machine-manager` reporter
  identity with a separate machine-scope in-memory store and one root route pair; the control
  shows with the setting off as agent tabs do (issue being corrected); fix the landing page's
  raw-JSON toast of the setting broadcast in place, with a test.
- My decision, asked of me by the architect: a Machine Manager started before this version is
  offered the view without turn state ("State not known yet", Stop disabled), not hidden — Tower
  cannot tell it apart from one that has not reported since a Tower restart.
- Line channel: a connection's scope is its route. Root route takes lines only for the Machine
  Manager; workspace routes never for it. A tightening for root-route connections to workspace
  agents (none in-tree send lines that way).

## Plan (2026-12-12)

Four phases, one commit each: machine-scope lifecycle reporting → machine-scope conversation server
→ pane through AgentPane → end to end on a scratch Tower (own config, CI step on 14106).

Plan review, iteration 1 (Codex REQUEST_CHANGES, Claude COMMENT). All key issues held up against
the tree, and the plan is revised:
- The run must begin before the Machine Manager's process is created, not at `goLive`, which runs
  after the replay wait. Otherwise the first turn's hooks are lost.
- The relaunch guard is split, so only the Machine Manager's own session resets its run.
- Emptying the machine store must raise a change event. On a relaunch the terminal is the same, so
  an open view would otherwise keep showing `working`.
- The pane bundle lacks the view's thirteen `--conversation-*` colour properties (set only in the
  dashboard's index.css). They are added to the pane, with a bundle test that every property read
  is set.
- `withRole` has an early return (directory role files) that must also append the reporter.
- One existing page test would silently change meaning: Spec 2141's `lineAndKey` sends its
  control-only line over the root route, which will now refuse workspace agents for scope. That
  call moves to the workspace route.

Plan sent to the architect; their word (2026-12-13 00:21 UTC): build it. Keep in view: merge main
when the machine-shell PR lands and re-run the suite; send the four screenshots when the pane first
works, before the PR; stop at the pr gate.
