# pir-2036 thread

## Plan phase (2026-12-02)
- Traced the chain: store counts reportedAt-only as change -> 500ms per-workspace overview-changed -> every window refetches and fires unconditionally.
- Surprise: the issue's "skip fire when overview equals cache" cannot work as stated. Live /api/overview diffed 10 s apart: `idleMs` moves on EVERY request, `lastDataAt` on PTY output, `agentState.activityAt` per report. Plan uses a volatile-field-free signature + a 60 s fire-anyway rule for time-derived labels.
- vscode architect's three constraints folded in: activityAt via 30 s timestamp-only throttle (worst case 30.5 s); PR view still fires on pendingPRs/errors changes (tested); expanded builder rows get a targeted 15 s timer.

## Plan revision 1 (architect + vscode architect review)
- Path rule can't be shared (it lives in the CLI package, and the extension only reaches sdk/types). The client copy is `resolveWorkspaceIdentity` in sdk/node, null on error, pinned to Tower's rule by a parity test in packages/codev.
- Filter fails open by construction: an event is dropped only when both sides resolve and differ. Resolution is memoized: no fs call per event.
- The signature now includes the classified attention per builder/architect, so codex/agy working↔waiting flips via lastDataAt still fire.
- Named #916 regression test through the new throttle; the expanded-row timer is a shared helper wired into both act-mode views (Agents + Cockpit own-workspace).
- Windows suites=true covers sdk/core/codev units; of apps/vscode it runs only workspace-views-security.

## Plan revision 2 (Tower stall evidence)
- Profiled before designing. Live-Tower probe: the stall is linear in windows × fan-out (p99 48/86/118/197 ms for 1/2/4/8 simulated windows); it is not connection count or JSON size.
- CPU profile of getOverview (shannon, 19 ms warm): ~44% loadCodevConfig re-read 4×/request, ~30% discoverBuilders, ~15% artifact dirs scanned twice. All sync fs on the event loop.
- Added: fleet targeted per-workspace refetch + per-workspace LWW, a 1 s debounce max-wait, and Tower single-flight per workspace (copy before enrichment). The overview build's own sync cost goes to a follow-up (not small: loadCodevConfig is shared with the CLI).
- The "after" latency measurement needs this branch's Tower running, i.e. a Tower restart: an owner decision at dev-approval.

## Implement phase (2026-12-02)
- Plan approved by the owner at a7b87df81 (relayed by main 2026-12-01T21:02Z).
- Tower: store flags `timestampOnly`; the broadcaster has two lanes (500 ms transitions, 30 s timestamp-only; a transition cancels a pending timestamp notification). The server OverviewCache single-flights concurrent builds per workspace + active set, gives each caller its own copy, and invalidate() detaches in-flight builds (otherwise a post-invalidate request could join a pre-invalidate build: the #916 class).
- sdk: `resolveWorkspaceIdentity` (node adapter, null on error) + parity test in packages/codev; `architectAttentionState` export.
- vscode: WorkspaceScope (memoized, fail-open), overview signature (volatile fields out, classified attention in), leading+trailing 300 ms throttle, fleet targeted refetch with listSeq + per-workspace seqs + 1 s max-wait, Status ignores overview-changed, ExpandedBuilderRefresher wired into the Agents view and the Cockpit (tracks the latest rendered row object: VS Code resolves targeted refreshes by element identity), getDiff in-flight dedupe.
- Gotcha: a targeted `onDidChangeTreeData(element)` with a stale row object is silently ignored by VS Code, hence `observe()` on every rendered child list.
- Side effect noted for the owner: the Status tree's tunnel/cron rows no longer refresh as a by-product of agent activity.

## Dev-approval follow-up: single-flight was a no-op (architect's question, confirmed)
- On a separate HTTP server (port 4199, this branch's dist, not the live Tower), 8 concurrent /api/overview for shannon made 8 builds, probe p99 151-166 ms. With the forge sections in memory the build has no real async gap, so it settles before the next request is read: single-flight never engages. The deferred-promise unit test could not see that.
- Replaced it with shared builds: reuse a settled build for SHARED_BUILD_REUSE_MS (1 s), keyed as before, dropped by invalidate() and on every overview-changed broadcast (tower-server broadcastNotification -> dropSharedOverviewBuilds). Same harness, a drop before each burst as Tower does: 1 build per burst, probe p99 13-17 ms.
- Gotcha: my first re-measure hit the stale server still on :4199 (pkill -f with an absolute path missed a relatively-launched node). Check the port owner before trusting a harness rerun.
- Spec 1647 forge-TTL tests step a fake clock 1 ms across TTLs; they drop shared builds before each call via an `unshared()` test helper (testing the forge layer, not sharing); the production option was removed at review.
- Follow-ups (main, 21:28Z): an e2e test against a spawned isolated Tower covers the broadcast drop (mutation-checked: fails with the line removed); a rejected build is never reused; the map is pruned per request (bounded by keys in the last 1 s); deviation recorded in the plan file. The PR body must repeat the deviation and its measurement.
