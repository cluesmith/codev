# Plan iteration 1: answers to the reviews

Codex: REQUEST_CHANGES. Claude: COMMENT. I checked each point against the tree before answering.
Every key issue was right, and the plan is revised for each.

## Codex

1. **`beginRun` at `goLive` is too late for a fresh launch.** Agreed. `spawnMachineManager` calls
   `createSession` at `machine-manager.ts:1187` and `goLive` at 1228, after the replay wait, so a
   fast first hook would get `no-run`, or be dropped as `previous-run` once delivered.
   - The run now begins before `createSession`, and the rollback ends it.
   - Reconnect begins it before its `goLive` (1012).
   - A test stamps a report between launch and `goLive` and expects it applied.
2. **Relaunch guard.** Agreed. The guard is split: `beginRun` only after `live.sessionKey` matches,
   and the early return for a missing PTY or profile comes after that.
   - Both relaunch events fire before the delayed respawn (`session-manager.ts:1583`, `1686`), so the
     start precedes the new child.
   - Tests cover the matching key without a profile, and another key, which changes nothing.
3. **SC7's named readers.** Agreed. Phase 1's test plan now has one test per reader:
   - the broadcast's two sources (`agentStateStore` and `agentLiveness` in `tower-server.ts:500,921`);
   - the served state that the overview, machine agents and workspace `/api/state` all read through
     `serveAgentState`;
   - the liveness sweep.

   The plan also says plainly that the instances are separate, so these tests guard the wiring.
4. **SC9's empty-store test.** Agreed. Phase 2's stream test now opens a machine stream with no
   report and expects its first `state` to carry `activity: null`.
5. **Optional cuts.**
   - The screenshots sent to the architect before the PR stay: the architect asked for them in
     writing.
   - The bundle size is now recorded in the PR only, not the commit message.

## Claude

1. **The view's colour properties are missing from the pane bundle.** Confirmed. The view's CSS reads
   thirteen `--conversation-*` properties that only `index.css` sets, which the pane bundle does not
   load (I diffed every `var(--…)` the two stylesheets read against what the pane sets: exactly those
   thirteen are missing).
   - Phase 3 sets them on `.codev-mm-pane`.
   - `paneBundle.test.ts` gains a check that every property the built stylesheet reads without a
     fallback is set in it.
2. **`withRole`'s early return.** Confirmed at line 644. The injection is appended on both return
   paths, and SC8's tests cover a `buildDirectoryRoleFiles` harness in both directions.
3. **SC14's suites assigned to no phase.**
   - Phase 2's acceptance now names `playwright.conversation.config.ts`.
   - Phase 3's names `playwright.machine-manager.config.ts`.

   Checking this also found a test that would silently change meaning: `spec-2141-input.test.ts`'s
   `lineAndKey` uses the root route. Its control-only line to a Claude Code architect (line 495)
   would still be `rejected`, but for scope, not content. That call moves to the workspace route, and
   the change is named in the PR.
4. **`connected` ordering.** Agreed. The plan says `afterGap` is read before
   `setStreamConnected(true)`. The page test's stand-in `setStreamConnected` assigns the variable, so
   reading it after the call fails the test.
5. **Emptying emits nothing.** Confirmed (`store.ts:336`). The refresh does end a stream when the
   Machine Manager stops. It does not on a relaunch, where the terminal is the same, so an open view
   would keep showing `working`.
   - `beginRun` and `endRun` now raise `AGENT_STATE_CHANGED` on the machine store after emptying.
   - Phase 1 tests the event, and phase 2 tests that an open stream sends `activity: null`.

Smaller points:
- `findByStateKey` keeps its `(workspacePath, agentId)` shape.
- The scoped refusal wording is cut, and `line-channel.ts` is not changed.
- The reason for a config of its own is now in the plan.
- The nudge: kept, as today, so the only change on that event is the toast and notification
  going away. This is narrower than the first draft, which also removed the nudge.
- `pagePlace`: no change needed, as noted.
