# PIR Plan: Stop per-tool-call sidebar refetch and redraw

## Understanding

Every agent tool call turns into a full sidebar redraw in every window. The chain, confirmed in code:

**Tower**

- `AgentStateStore.apply` counts a report as a change when only `reportedAt` moved
  (`packages/codev/src/agent-farm/servers/agent-state/store.ts:171-178`). A `tool-activity`
  report while already `working` moves nothing but `reportedAt`, so each tool call emits
  `AGENT_STATE_CHANGED`.
- `coalesceAgentStateChanges` turns that into one `overview-changed` per workspace per 500 ms
  (`agent-state/broadcast.ts`, wired at `tower-server.ts:450-458`). The SSE stream is unscoped:
  every window of every workspace receives it. The envelope does carry `workspace`.

**Extension**

- `OverviewCache` refetches on every non-heartbeat SSE event, with no workspace filter and no
  debounce, and fires `onDidChange` after every successful fetch
  (`apps/vscode/src/views/overview-data.ts:35-38, 63-81`). Everything overview-backed (Agents,
  Backlog, Pull Requests, Recently Closed, Cockpit, panels, status bar, badge) redraws from that.
- `TowerFleetCache` (300 ms debounce) refetches `/api/workspaces` plus every active workspace's
  overview, then fires unconditionally (`views/tower-cache.ts:183-221`).
- `StatusProvider` fires on every SSE event (`views/status.ts:12`); its `getChildren` makes two
  Tower calls (tunnel, cron), neither of which any SSE event reports on.
- `BuildersProvider` fires a whole-tree refresh per overview change (`views/builders.ts:142`). An
  expanded builder row re-runs its file children through `BuilderDiffCache.getDiff`
  (`builder-diff-cache.ts:117-142`): 15 s TTL, no in-flight dedupe, so concurrent misses spawn git
  twice.
- The `sse-client.ts:9-12` header says the overview cache "self-throttles via its `loading`
  guard". It no longer does (#916 replaced the guard with last-write-wins).

### The fix-shape hypothesis, checked against the real payload

The issue's "skip the change event when the fetched overview equals the cached one" **does not
work as stated**. I fetched `/api/overview` for this workspace twice, 10 s apart, from the live
Tower (80 KB, nothing structural changing) and diffed it. Three fields moved:

| Field | Moves | Who reads it |
|---|---|---|
| `builders[].idleMs` | **every request** (computed against Tower's clock) | nothing in `apps/vscode` or the SDK |
| `builders[]/architects[].lastDataAt` | on every PTY output frame | SDK attention classifier (5 min silence → waiting); `[elapsed]` badge in `builder-row.ts:159-162` |
| `agentState.activityAt` | on every accepted report | SDK background-work staleness bound only |

So a whole-payload equality check never holds while anything is running. The comparison has to
exclude these three fields, and something else has to keep the **time-derived** rendering fresh
(the idle-waiting flip after 5 min of silence and the minute-granular `[elapsed]` badges), which
today happens incidentally because every refetch fires. That is designed in below.

### The three constraints from the vscode architect

1. **`activityAt` freshness.** Chosen: a coarse throttle on timestamp-only broadcasts, not full
   suppression (details in Proposed Change, Tower). Worst-case staleness of `activityAt` for an
   SSE-connected client: **30.5 s** (30 s throttle + 0.5 s coalesce), independent of any client
   poll setting. Full suppression would leave the bound to each client's poll, which can be `0`
   (`codev.overviewRefreshSeconds`) or paused while views are hidden, so it would be unbounded for
   the Lane Card (#1672). The SDK's background-work bound is unaffected either way: while
   `backgroundWork` is held, `activityAt` only moves on transitions (a claim-less repeated turn end
   leaves it alone, `store.ts:138-143`, and any new turn or tool call clears `backgroundWork`, which
   is itself a transition), so the 30 min bound is always computed from a value that arrived with
   a transition broadcast.
2. **Pull Requests view.** The change signature covers every field except the three volatile ones,
   so a change to `pendingPRs` or `errors` still fires `onDidChange`, and `PullRequestsProvider`
   still prunes and redraws. Tested explicitly (see Test Plan).
3. **Builders tree.** Today the expanded row's file list updates as a side effect of per-call
   redraws (about every 15 s while an agent works, TTL-bound). Once overview ticks stop, a timer
   takes over: while a builder row is expanded and the view is visible, every 15 s fire a
   **targeted** `onDidChangeTreeData(row)` for that row only, which re-queries its children through
   the diff cache. Same git cadence as today's worst case, without redrawing the rest of the tree.
   The issue's "stop re-running builder file children on overview ticks" is therefore only half
   right: real overview changes still redraw the whole tree (and re-query expanded children behind
   the TTL), which is correct; what stops is the per-call tick.

## Proposed Change

### Tower: split transitions from timestamp-only changes

- `store.ts`: classify an accepted report.
  - **Transition**: new agent, `activity`, `backgroundWork`, or needs-input detail changed.
  - **Timestamp-only**: only `reportedAt` moved.
  - Emit `AGENT_STATE_CHANGED` with `{ workspacePath, agentId, timestampOnly: boolean }`.
    `ApplyOutcome` stays `changed` for both (the route's response semantics do not change).
- `broadcast.ts`: `coalesceAgentStateChanges` keeps the 500 ms per-workspace coalescer for
  transitions. Timestamp-only changes go to a per-workspace throttle
  (`AGENT_STATE_TIMESTAMP_BROADCAST_MS = 30_000`): the first one in a quiet workspace schedules a
  notification 30 s out; further ones ride it. A transition notification for that workspace
  cancels the pending timestamp one (the refetch it triggers already carries the latest
  `activityAt`). Liveness flips (`liveness.ts:238`) carry no `timestampOnly`, so they stay on the
  fast path.
- Result for one working agent: at most two `overview-changed` per minute from timestamp
  freshness, plus one per real transition (turn start, turn end, needs-input, death), instead of
  up to two per second.

### Extension

- **Workspace scoping** (new `apps/vscode/src/sse-workspace-scope.ts`): `isForOtherWorkspace(data,
  ownWorkspace)` parses the envelope; true only when the envelope names a `workspace`, this window
  knows its own, and the two differ after `path.resolve` and `realpathSync` (Tower keys by the
  symlink-dereferenced path; case-folded on win32, matching `normalizeWorkspacePath`). Unscoped
  events (most non-agent `overview-changed` today) still refresh, so nothing that works now stops
  working.
- **`OverviewCache`** (`overview-data.ts`):
  - Ignore SSE events for another workspace.
  - Leading-edge throttle with a trailing run (300 ms window): the first event fetches at once, so
    a transition reaches the sidebar no later than today; further events in the window collapse
    into one trailing fetch. Direct `refresh()` callers stay immediate.
  - Fire `onDidChange` only when the new overview's **change signature** differs from the cached
    one, or when the last fire was at least 60 s ago. The signature is the payload with `idleMs`,
    `lastDataAt` and `agentState.activityAt` removed (new `overviewSignature()` in a small module
    shared with the fleet cache). The 60 s rule keeps time-derived labels as fresh as today's
    guaranteed bound (the 60 s poll) even with the poll set to `0`. Data is still committed on
    every successful fetch, so readers always see the latest timestamps.
- **`TowerFleetCache`** (`tower-cache.ts`): same rule. Fire only when the workspace list, any
  attention summary, or any workspace's overview signature changed, or 60 s since the last fire.
  It keeps listening to every workspace's events (cross-workspace is its job).
- **`StatusProvider`** (`status.ts`): stop redrawing on `overview-changed`; keep connection,
  preflight and other SSE types. Nothing it renders comes from the overview.
- **Builders tree**: the expanded-row timer above, owned by `BuildersProvider`, tracking expansion
  through the tree view's `onDidExpandElement` / `onDidCollapseElement` and visibility (the
  accordion already allows one open builder row at a time).
- **`BuilderDiffCache.getDiff`**: in-flight dedupe per builder, as `getPullRequestDiff` already
  has.
- **`sse-client.ts`**: correct the header comment (consumers throttle themselves; the overview
  cache now does it with a throttle, scope filter and change signature).

## Files to Change

- `packages/codev/src/agent-farm/servers/agent-state/store.ts:55-58, 171-180` — `timestampOnly` on
  the change payload.
- `packages/codev/src/agent-farm/servers/agent-state/broadcast.ts` — two lanes: 500 ms transitions,
  30 s timestamp-only throttle, transition cancels pending timestamp.
- `packages/codev/src/agent-farm/servers/tower-server.ts:445-458` — comment only, if the wiring
  shape is unchanged.
- `packages/types/src/agent-state.ts:50-52` — doc on `activityAt`: refreshed to clients within
  about 30 s.
- `apps/vscode/src/sse-workspace-scope.ts` — new, envelope workspace match.
- `apps/vscode/src/views/overview-signature.ts` — new, volatile-field-free signature.
- `apps/vscode/src/views/overview-data.ts` — scope filter, throttle, signature-gated fire.
- `apps/vscode/src/views/tower-cache.ts:183-221` — signature-gated fire.
- `apps/vscode/src/views/status.ts:12` — ignore `overview-changed`.
- `apps/vscode/src/views/builders.ts` + `extension.ts` (where the Agents tree view is created) —
  expanded-row refresh timer.
- `apps/vscode/src/views/builder-diff-cache.ts:117-142` — in-flight dedupe.
- `apps/vscode/src/sse-client.ts:7-13` — comment.
- Tests alongside each (below).

## Risks & Alternatives Considered

- **Risk: a window's own events filtered out by a path-spelling mismatch** (symlinked checkout,
  Windows drive case), which would freeze the sidebar. Mitigation: compare resolved and real paths,
  case-folded on win32; the filter only drops events that *name a different* workspace; unit tests
  cover symlink and case. Plus the periodic poll still refreshes.
- **Risk: a time-derived label goes stale** (waiting flip, `[elapsed]`). Mitigation: the 60 s
  fire-anyway rule matches today's guaranteed bound; documented.
- **Risk: a consumer depends on per-call broadcasts.** Grepped: `activityAt` is read only by the
  SDK staleness check; `idleMs` by nothing in the extension or SDK. The web dashboard refetches on
  `overview-changed` and gains the same reduction; it reads none of the timestamp fields per call.
- **Alternative: full suppression of timestamp-only broadcasts.** Rejected for constraint 1:
  freshness would depend on each client's poll, unbounded when it is off.
- **Alternative: have Tower drop `idleMs` and the timestamps from the payload.** Rejected: a wire
  change other consumers may read; out of scope.
- **Alternative: scope the SSE stream server-side (per-workspace subscription).** Better long term,
  but it changes the `/api/events` contract for every client and the fleet cache needs all
  workspaces anyway. Client-side filtering gets the same effect here.
- **Not addressed:** `hasReview`'s `readdirSync` per builder per render (`architect-tree.ts:836-850`)
  just runs far less often; typing latency over the relay (#1708) is not measured here.

## Test Plan

**Unit (vitest)**

- `store.test.ts`: a same-activity `tool-activity` emits with `timestampOnly: true`; working →
  needs-input, needs-input → working, → idle, background-work set/cleared, first report, all emit
  with `timestampOnly: false`.
- `broadcast.test.ts` (fake timers): a burst of timestamp-only changes yields one notification at
  30 s; a transition yields one at 500 ms and cancels a pending timestamp one; **regression guard**:
  a needs-input / idle / liveness-dead change arriving during a pending 30 s timestamp window still
  notifies at 500 ms.
- `overview-data` tests: an event for another workspace does not fetch; an unscoped event and an
  own-workspace event do; a burst fetches once immediately plus one trailing; a refetch differing
  only in `idleMs`/`lastDataAt`/`activityAt` does not fire; a change to `agentState.state` fires;
  **a change to `pendingPRs` fires and a change to `errors.prs` fires** (constraint 2, asserted
  through `PullRequestsProvider.onDidChangeTreeData`); a volatile-only change fires once 60 s have
  passed.
- `tower-cache` tests: unchanged fleet does not fire; a changed attention or overview does.
- `builder-diff-cache` test: two concurrent misses share one `getBuilderChanges` call.
- Builders timer test: an expanded, visible builder row gets a targeted refresh every 15 s; none
  when collapsed or hidden.
- `sse-workspace-scope` tests: symlinked path, trailing slash, win32 case.

**Manual, real Tower, browser (the dev-approval check)**

1. Build and run Tower from this worktree; open the web Codev IDE on this workspace and a second
   workspace; get at least two agents working.
2. Before/after event count: `curl -N` `/api/events` for 3 min, count `overview-changed` by
   workspace, with the same agents and a comparable workload, on `main`'s Tower and on this
   branch. Record both in the PR.
3. Watch the sidebar while agents run tool calls: no progress bar under Agents, no sync badge on
   the Codev icon, except at a real change.
4. Trigger a needs-input (a permission prompt) and a turn end: the row changes within about a
   second, as today.
5. Expand a builder row while its agent edits files: the file list updates within about 15 s.
6. Playwright screenshots of the idle sidebar with agents working, per the testing guide.
