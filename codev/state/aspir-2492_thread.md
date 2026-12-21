# aspir-2492 thread

## Specify
- Issue comments correct the body: MachineTreeSection and StuckSession live in apps/web/src/machine/.
- terminalId/harness follow the Stuck items' rule (stuckRecord: writable session; resolved profile app).
- Tunnel path: fields only while the tunnel has a connected registration (#2403's precondition); stripped per request otherwise. Peer read's allowlist unchanged (no grant opens a terminal).
- Tree: action descriptor + content slot inside the agent row's own cell; nothing extra rendered when hooks are absent or return null.

## Plan
- Four phases: read_live_terminal, builder_timing, tree_slot, browser_and_docs. Review points folded into the plan (sessionAgentOf exported, tunnel mock factories, marker value test, collapse test, real AgentPane in the composed browser case).

## Implement: read_live_terminal
- Context refresh at the implement boundary; resumed from the state file.
- `applyLiveAgentFacts` now also returns `builderTerminals` (role id → registry name, terminal id, session); architects' sessions are looked up by `ArchitectState.terminalId`.
- `MachineAgentsSources.harnessOf` (Tower: `resolveProfileForSession(session, sessionAgentOf(agent))?.app`), same identity as `stuckRecord`.
- Route strips both fields per request (`withoutLiveTerminals`, a copy) when `isOverTunnel(req)` and `connectedCloudServerUrl()` is null.
- Peer read unchanged: the shared fixture now plants sentinel `terminalId`/`harness`, so the existing "no sentinel in any answer" test proves the allowlist leaves them out.
- porch's tests check failed on 5 tests in files this change does not touch (IDE PATH tests that always fail with node in /usr/bin; stream.test large window; bugfix-2313 config watcher, which looks flaky). ide-version and stream.test fail the same way on main. Reported to the architect; waiting.
- Architect: fix #2485's tests in this PR. Commit 459603ae5: IDE PATH tests use directories that are never Node's; the stream window test judges the allowance by every queue length Tower reads (the OS socket buffers take the window at a machine-dependent time). Config-watcher test was flaky: it passed on rerun.

## Implement: builder_timing
- Context refresh at the plan-phase boundary; resumed from the state file.
- Estimate record gains `estimateChangedAt`: `writeEstimate` reads the previous record; same figure keeps its change time, new figure (or an unreadable previous record) moves it. Old records read with it equal to `setAt`; a malformed one makes the whole record null.
- Porch's `writeState` sets `phase_since` whenever the (`phase`, `current_plan_phase`) pair differs from the file it replaces (no file or unparseable file counts as a change; a stored `complete` compares as `verified`, matching `readState`'s migration). One place, so init, advance, plan-phase advance and rollback are all covered. `porch repair` still writes `status.yaml` itself; a repaired record picks up `phase_since` at porch's next change of phase.
- Overview parses `phase_since` (a non-instant reads as null); overview, machine and peer builder rows carry `estimateAt`, `estimateChangedAt`, `phaseSince`; peer rules check them as optional nullable instants; the page's validator takes absent, null or a time.
- porch's tests check failed on spec-2296-comparer's half-written case (same-size writes sharing an mtime; flaky here, 2 of 3 alone). On the architect's word, cherry-picked 2496's fix 7c55e686c, test file only; it then passed 5 of 5 alone.
- porch's second tests run failed on session-manager.test.ts 'spawns a shellper and returns connected client' (/bin/echo exited before the size assertion; 2 of 5 alone). On the architect's word, cherry-picked 2496's fix b7c4bbb03; 5 of 5 alone. Failing runs had left 7 orphan test shellpers from this worktree: one SIGTERM each, all gone.

## Phase 3 tree_slot (2026-12-20)

- Baseline first (6a63b0fbd): `MachineTreeView.baseline.test.tsx` + `__baselines__/machine-tree.html`, captured from the component as it was. Generated ids (`id`, `aria-*`, and React Aria's `data-collection`, which carries one too) are renumbered in order of appearance. The file is written only with `UPDATE_BASELINE=1`; vitest's `toMatchFileSnapshot` refused in this setup ("snapshot state not found"). Both cases pass after the change: hooks absent, and hooks returning null.
- Slot (6b0617e7a): `agentAction` / `agentContent` on `MachineTreeSectionProps`; an `AgentRow` component inside each architect/builder `TreeItemContent`, so the hooks are asked only for drawn rows. The action wraps the open icons in `codev-machine-row__actions` only when present (byte-identity otherwise). Model nodes gain `row`.
- Event isolation: in `keyboardNavigationBehavior="tab"` React Aria's row already stops keys from its children at bubble time; typeahead's capture handler acts only mid-search. The slot still stops keys, pointer, click and **focus** at bubble: without the focus stop, focusing inside the content when the tree had no focused row made the collection move focus to the first row (a test catches it). Removing the stoppers fails the keys and focus tests; the pointer test does not fail in jsdom, so phase 4's browser test must cover pointer presses.
- `LiveSession` (5097676a1) extracted; `StuckSession` maps its opened session onto it (tab fallback to the stuck item's id kept). New `LiveSession.test.tsx`.
- apps/web: check-types clean, build ok, 2852 tests pass.

## Phase 4 browser_and_docs (2026-12-20)

- Fixture page `playwright/fixture/machine-tree.{html,tsx}` (`?hooks=none|toggle|live`), spec `playwright/machine-tree-slot.spec.ts`, preloaded in `global-setup.ts`. 8 cases: 4 scenarios at 390 px and at 1280 px. The composed case is the real `LiveSession` and `AgentPane` over the fake PTY socket, with nothing stubbed but the socket and the stub Tower's setting (off). The terminal draws inside the slot with height > 0, takes the focus with a fine pointer, and keys reach the socket's frames, not the tree.
- The browser found two real faults the jsdom tests could not:
  1. **Tab from the content's last stop** went to the *next row's name link*: the slot stopped Tab too, so React Aria's row never handed it on to the collection's tab-out. Now the slot lets Tab through (`stopKeyAtSlot`). Tab from the content leaves the tree, as it does from a closed row's last icon, and the tree stays one tab stop.
  2. **A press on the content's blank area focused the row**: the browser gives focus to the nearest focusable ancestor, the row (tabindex -1). The slot is now `tabIndex={-1}` itself, so it takes that focus. This closes the known gap from phase 3.
  Mutation check: dropping either fix fails exactly its own case at both widths. With every stopper removed, only the press case fails: React Aria's row already stops non-Tab keys from children, so for keys the stoppers are a second guard.
- Spec wording: it says Tab goes on from the content "then the next row". In a treegrid only one row is a tab stop, so Tab leaves the tree and the arrows reach the next row. That was already true of every row's controls. The test asserts what the browser does, and the review names the difference.
- Docs: arch.md (`/api/machine/agents` row: the fields and their per-path rule; porch `phase_since` under status.yaml; tree hooks, LiveSession and the slot's key/press rules after the Attention-tab StuckSession note), plus one clause in `resources/commands/agent-farm.md`, the same in codev/ and codev-skeleton/.

## Review (2026-12-20)
- Context refresh at the review boundary; resumed from the state file.
- Review written; one cold lesson (Testing: React Aria slot needs a browser check for Tab and blank-area presses). No hot-tier changes. Gemini gave no output in spec or plan rounds.
