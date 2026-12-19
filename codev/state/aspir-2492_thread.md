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
