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
   The 30 s value is a named constant, `AGENT_STATE_TIMESTAMP_BROADCAST_MS` (`broadcast.ts`),
   documented there. The `activityAt` doc in `packages/types/src/agent-state.ts` says "refreshed to
   clients within about 30 s" and names that constant.
2. **Pull Requests view.** The change signature covers every field except the three volatile ones,
   so a change to `pendingPRs` or `errors` still fires `onDidChange`, and `PullRequestsProvider`
   still prunes and redraws. Tested explicitly (see Test Plan).
3. **Builders tree.** Today the expanded row's file list updates as a side effect of per-call
   redraws (about every 15 s while an agent works, TTL-bound). Once overview ticks stop, a timer
   takes over: while a builder row is expanded and the view is visible, every 15 s fire a
   **targeted** `onDidChangeTreeData(row)` for that row only, which re-queries its children through
   the diff cache. Same git cadence as today's worst case, without redrawing the rest of the tree.
   Both act-mode views get it, the Agents view and the Cockpit's own-workspace tree (see Proposed
   Change).
   The issue's "stop re-running builder file children on overview ticks" is therefore only half
   right: real overview changes still redraw the whole tree (and re-query expanded children behind
   the TTL), which is correct; what stops is the per-call tick.

### Tower stall per event (issue comment, 2026-12-01): profiled

The architect's comment measured each `overview-changed` stalling Tower by about 200 ms
(`GET /api/workspaces` p99 15 → 206 ms at 2 events/s; relayed-shell keystroke echo p90 12 →
173 ms). The fan-out explanation was an inference, so I checked it before designing around it.

**1. Event-loop stall vs concurrent fleet fan-outs**, against the live Tower. 7 active
workspaces; a prober hits `GET /api/workspaces` every 15 ms; a burst of k simulated windows each do
`fetchFleet`'s requests (`/api/workspaces` plus `/api/overview` for each active workspace):

| Burst | Probe p99 |
|---|---|
| none | 19 ms |
| 1 window fan-out | 48 ms |
| 2 | 86 ms |
| 4 | 118 ms |
| 8 | 197 ms |
| 8 × `/api/overview` for `cluesmith/codev` (78 KB) | 23 ms |
| 8 × `/api/overview` for `cluesmith/shannon` (81 KB) | 151 ms |
| 8 × `/api/workspaces` | 19 ms |

- The stall grows linearly with windows × fan-out, about 25 ms of blocked event loop per window
  per event, and it reproduces the reported ~200 ms.
- **The inference holds:** the fleet fan-out is the multiplier.
- It is **not** connection count (`/api/workspaces` ×8 is free) and **not** JSON size (two 80 KB
  payloads differ sevenfold in cost).
- The cost is per-workspace **synchronous** work in the overview build. Sequential
  `/api/overview` times per workspace: 1 to 19 ms, and `shannon` alone is 19 ms.

**2. CPU profile of `OverviewCache.getOverview`.** `node --cpu-prof` over 40 warm calls for
`shannon`, run in a separate process against `main`'s built `dist` (not the live Tower). Warm average
19.1 ms per call (`codev`: 3.5 ms). Forge sections were served from the in-memory 30 s cache, so
no forge calls ran. Inclusive time inside `getOverview`:

| Where | Share | What |
|---|---|---|
| `loadForgeConfig` → `loadCodevConfig` (+ `readProtocolJson`) | ~44% | the workspace config and protocol JSON re-read and re-parsed **several times per request** (`overviewPlan`, `overviewBackend`, `issueIdKindFor`, `resolveForgeConfig`) |
| `discoverBuilders` | ~30% | `readdirSync` of `.builders/` plus each worktree's `status.yaml` |
| `scanArtifactDir` | ~15% | `readdirSync` of specs/plans/reviews, done **twice** per request (backlog and recently-closed) |
| `deriveBacklog`, SQLite open, regexes | rest | small |

`readdir` and `readFileUtf8` are the top self-time entries. All of this is synchronous
`fs` on Tower's event loop, so it blocks every relayed terminal while it runs.

**What this changes in the plan**

- Fewer events alone (the Tower broadcast split) reduces how often the stall happens, not its
  size. Three more changes reduce its size:
  - the fleet cache refetches only the named workspace (Proposed Change);
  - a max-wait on the fleet debounce, so sustained events cannot starve it;
  - Tower single-flight on concurrent overview builds of the same workspace.
- Even with per-workspace refetch, a `shannon` event still makes **every** window fetch
  `shannon`'s overview: W × 19 ms. Single-flight collapses those concurrent identical requests into
  one build, because the windows' requests all start within a few ms of the same SSE event. That
  is why it is in scope.
- Making the overview build itself cheap (config memoization, builder discovery, one artifact
  scan) is a real defect, but it is **not small**. `loadCodevConfig` is shared across Tower and
  the CLI, and caching it changes config-freshness semantics everywhere. It belongs in a
  follow-up, with this profile attached (see Risks).

## Proposed Change

### Tower: split transitions from timestamp-only changes

- `store.ts`: classify an accepted report.
  - **Transition**: new agent, `activity`, `backgroundWork`, or needs-input detail changed.
  - **Timestamp-only**: only `reportedAt` moved.
  - Emit `AGENT_STATE_CHANGED` with `{ workspacePath, agentId, timestampOnly: boolean }`.
    `ApplyOutcome` stays `changed` for both (the route's response semantics do not change).
- `broadcast.ts`: `coalesceAgentStateChanges` keeps the 500 ms per-workspace coalescer for
  transitions. Timestamp-only changes go to a per-workspace throttle under a named, documented
  constant, `AGENT_STATE_TIMESTAMP_BROADCAST_MS = 30_000`. The `activityAt` doc in
  `packages/types/src/agent-state.ts` says clients see it refreshed within about 30 s and names
  that constant. The first one in a quiet workspace schedules a
  notification 30 s out; further ones ride it. A transition notification for that workspace
  cancels the pending timestamp one (the refetch it triggers already carries the latest
  `activityAt`). Liveness flips (`liveness.ts:238`) carry no `timestampOnly`, so they stay on the
  fast path.
- Result for one working agent: at most two `overview-changed` per minute from timestamp
  freshness, plus one per real transition (turn start, turn end, needs-input, death), instead of
  up to two per second.

### Extension

- **Workspace scoping.** A window skips an event only when it can prove the event belongs to a
  different workspace.
  - *Where the path rule lives.* Tower's canonical rule is `normalizeWorkspacePath` /
    `workspaceKey` (`packages/codev/src/agent-farm/utils/workspace-path.ts` over
    `lib/platform/{posix,windows}/host-paths.ts`). The extension cannot import it: it lives in the
    `@cluesmith/codev` CLI package, and the extension depends only on `codev-sdk`, `codev-types`
    and other client packages. It also cannot move to `codev-types` (wire contracts only, no
    `node:*`), and `codev-core` is server-side (#1189). Moving Tower's rule into a shared package
    would relocate Windows-critical keying code (the native-answer cache, injectable ops, the
    `global.db` key), which is a refactor out of scope here. So the rule **is not shared**. The
    client gets a minimal copy in the one place both sides can reach:
    `packages/sdk/src/node/workspace-path.ts`, exported as `@cluesmith/codev-sdk/node/workspace-path`
    (the sdk's Node adapter, where `node:fs` is allowed). It exports
    `resolveWorkspaceIdentity(path): string | null`. That is `realpathSync` (on win32
    `realpathSync.native`, then upper-cased drive and case-folded, mirroring `workspaceKey`).
    It returns **`null` on any error**. It deliberately has no `path.resolve` fallback, unlike
    Tower's rule: for the filter, an unresolvable path means "unknown", not a best guess.
  - *Parity test.* `packages/codev` already depends on `codev-sdk`, so a test there pins the two
    over one fixture table of **existing** paths. For each pair, `resolveWorkspaceIdentity(a) ===
    resolveWorkspaceIdentity(b)` must equal Tower's `normalizeWorkspacePath(a) ===
    normalizeWorkspacePath(b)` (with `workspaceKey` on Windows). The pairs are: a symlinked
    checkout vs its target, a trailing slash, `.`/`..` segments, and Windows drive-letter and
    component case (through the platform seam the Windows host-paths tests already use, and for
    real on the Windows run). For a path that does not exist, the client returns `null` where Tower
    falls back to `path.resolve`. That divergence is intentional and asserted.
  - *No filesystem call per event.* `apps/vscode/src/sse-workspace-scope.ts` holds a
    `WorkspaceScope`.
    - It resolves the window's own path once, and again only when
      `connectionManager.getWorkspacePath()` returns a different string.
    - It memoizes the envelope side by the raw `workspace` string, in a small bounded map (cleared
      past 64 entries). Tower spells a workspace one way, so steady state is one map hit per event
      and no I/O.
  - *Fail-open, by construction.* `scope.isForOtherWorkspace(data)` returns true **only** when all
    of these hold: the envelope parses, it names a `workspace`, the window knows its own workspace,
    **both** sides resolved without error, and the two identities differ. Every other case means
    "not provably another workspace", and the cache refetches. That includes an unparseable
    envelope, a missing `workspace`, a window with no workspace, and a resolve error on either
    side (a path that does not exist where the extension host runs, such as a remote host or a
    removed workspace). So a wrong or unresolvable path can cost extra refetches, but it can never
    filter out the window's own events. A frozen sidebar is impossible by construction, not merely
    rescued by the poll. Unscoped events (most non-agent `overview-changed` today) also still
    refresh.
- **`OverviewCache`** (`overview-data.ts`):
  - Ignore SSE events for another workspace.
  - Leading-edge throttle with a trailing run (300 ms window).
    - The first event fetches at once, so a transition reaches the sidebar no later than today.
    - Any event that arrives while that leading fetch is in flight, or later in the window,
      schedules exactly one trailing fetch, which **starts after** the latest such event.
    - The existing `latestSeq` last-write-wins stays, so a slow early fetch can never overwrite a
      later one. This keeps the #916 guarantee: a burst (`porch done --pr`, `--merged`,
      `afx cleanup`) always ends on the final server state.
    - Direct `refresh()` callers stay immediate.
  - Fire `onDidChange` only when the new overview's **change signature** differs from the cached
    one, or when the last fire was at least 60 s ago. Data is still committed on every successful
    fetch, so readers always see the latest timestamps.
  - The signature comes from `overviewSignature(data, now)`, a new module shared with the fleet
    cache. It has two parts:
    - **The payload** with `idleMs`, `lastDataAt` and `agentState.activityAt` removed.
    - **The rendered attention state of every agent, evaluated at fetch time**, through the same
      classifiers the rows use: `classifyBuilderRow(b, now)` (`builder-row.ts`, over the SDK's
      `agentAttentionState` / `isIdleWaiting`) per builder, and the SDK classifier per architect.
      The SDK's architect classification is currently private (`classifyServedState` inside
      `deriveAttention`), so the plan exports a thin `architectAttentionState(a, now)` beside
      `agentAttentionState`, with the same logic, so the extension never re-derives it.
  - Why the attention part is needed: these states are derived from the excluded timestamps (5 min
    PTY silence reads `working` as waiting, a stale `working` reads as idle, the 30 min
    background bound). An agent with no lifecycle reporter (codex, agy) changes its rendered state
    through `lastDataAt` alone, so without this part, a working↔waiting flip would wait for the
    60 s rule. Classifications are discrete, so they add no per-request churn.
  - The 60 s rule remains only for the minute-granular `[elapsed]` badges. It keeps them as fresh
    as today's guaranteed bound (the 60 s poll) even with the poll set to `0`.
- **`TowerFleetCache`** (`tower-cache.ts`):
  - *Targeted refetch, only for an active workspace.* An event whose envelope names a workspace
    the fleet currently holds **as active** refetches **that workspace's overview only**: one
    request, not `listWorkspaces` plus N.
    - Matching is by exact string. The fleet's `workspace.path` and the envelope's `workspace` are
      both Tower's own spelling of the same key. A Windows-run test pins that (see Test Plan).
    - Every Tower broadcast is `overview-changed`, so a workspace start or stop also arrives as a
      scoped event. A named workspace that is in the fleet but **dormant** therefore gets the
      **full fan-out**, as an unknown workspace does. Otherwise a just-started workspace would stay
      dormant in the fleet views until the 20 s poll.
    - *Stop direction (active → dormant).* A targeted fetch that returns `null` keeps
      last-known-good for that workspace **and schedules one full fan-out** through the debounce.
      So a stopped workspace's row goes dormant on the next fan-out (about 300 ms), not after a
      stale-live 20 s. The cost of a Tower blip is one extra fan-out that also fails into
      last-known-good. Concurrent fan-outs still coalesce into one (`refresh`'s
      single-runner-plus-rerun), so a run of null results cannot stack fan-outs.
    - An envelope naming a workspace *not* in the fleet (a newly registered one), an unscoped
      event, a reconnect, and the 20 s poll all do the full fan-out, as today. So any mismatch fails
      open to the full fetch, never to no fetch.
    - Named workspaces arriving within one debounce window are collected into a set and fetched
      together. Any unscoped, unknown or dormant name in the window upgrades it to one full
      fan-out.
  - *Sequences: one for the list, one per workspace.*
    - **Fleet-level sequence** (`listSeq`): bumped by each full fan-out. A fan-out commits the
      **list** (membership, names, `active` flags, entry order) only if its `listSeq` is still
      current, so an older list never overwrites a newer one. The "an empty list does not blank a
      populated fleet" rule is evaluated at commit time, against the list currently held, not the
      one held when the fan-out started.
    - **Per-workspace sequence map**: a full fan-out takes a sequence for every active workspace it
      fetches; a targeted fetch takes one for its own workspace. An overview or attention result
      commits only if its workspace's sequence is still current.
    - *Mixed landing.* A full fan-out commits the list metadata from its own `listWorkspaces`
      result. For a workspace whose targeted result landed with a newer sequence while the fan-out
      was in flight, it **keeps that newer overview and attention** and discards its own older one
      for that workspace. A failed fetch on either path keeps last-known-good.
    - A targeted result for a workspace the committed list no longer holds is dropped.
  - *Debounce max-wait.* The 300 ms trailing debounce gets `REFRESH_MAX_WAIT_MS = 1000`: a refresh
    runs no later than 1 s after the first pending event, however often events keep coming.
    Today, events less than 300 ms apart starve it indefinitely: the second defect in the comment.
  - *Signature-gated fire.* Fire only when the workspace list, any attention summary, or any
    workspace's overview signature changed, or 60 s since the last fire (the same signature as
    `OverviewCache`).
  - It still listens to every workspace's events (cross-workspace is its job).
- **Tower: single-flight overview builds** (`tower-routes.ts` `handleOverview`, `overview.ts`
  `OverviewCache.getOverview`). Concurrent requests for the same workspace and the same active-builder
  set share one in-flight `getOverview` promise.
  - Each request then applies its own per-request enrichment (`lastDataAt`, `agentState`) to a
    **copy** of the shared result's `builders` and `architects`, because `handleOverview` mutates
    those rows today. That copy is the one correctness hazard of sharing, and it gets a test.
  - Freshness is unchanged in practice: a joining request gets a build that started at most one
    build-time (≤ 20 ms here) earlier, behind a forge cache that is already 30 s.
  - The window's own `OverviewCache` fetch and the fleet's fetch of the same workspace collapse
    the same way.

- **`StatusProvider`** (`status.ts`): stop redrawing on `overview-changed`; keep connection,
  preflight and other SSE types. Nothing it renders comes from the overview.
- **Expanded builder rows**: the 15 s refresh timer lives in a shared helper,
  `ExpandedBuilderRefresher` (new `apps/vscode/src/views/expanded-builder-refresher.ts`).
  - *Which views get it.* Builder file children are produced by the shared `ArchitectTreeBuilder`
    (`architect-tree.ts`, `fileChildren`), but only in `act` mode. Two views build act-mode trees:
    - the **Agents view** (`BuildersProvider`, `builders.ts:135`);
    - the **Cockpit**, for this window's own workspace (`cockpit.ts:535`).

    Navigate-mode builder rows (the Cockpit's other workspaces) are leaves and never expand. Both
    act-mode hosts wire the helper.
  - *How it works.* Each host gives it its `TreeView`'s `onDidExpandElement` /
    `onDidCollapseElement` / visibility, a predicate that picks out builder rows (a
    `BuilderTreeItem`, or the Cockpit node wrapping one), and the host's own targeted fire
    (`changeEmitter.fire(element)`). While at least one builder row is expanded and the view is
    visible, every 15 s it fires that row only.
  - *When it stops.*
    - on collapse;
    - while the view is hidden;
    - on `dispose()` (the host disposes it with its subscriptions);
    - when the row's builder disappears, checked on every overview change and at each tick against
      `getData().builders` (cleaned up, or a row the accordion re-versioned away).
- **`BuilderDiffCache.getDiff`**: in-flight dedupe per builder, as `getPullRequestDiff` already
  has.
- **`sse-client.ts`**: correct the header comment (consumers throttle themselves; the overview
  cache now does it with a throttle, scope filter and change signature).

## Deviation from the approved plan (recorded during implementation)

**The Tower single-flight was replaced by a 1 s shared build.** The architect raised it at dev
review, and the architect and owner were told.

- **Why:** single-flight never engages in a real server. With the forge sections served from
  Tower's in-memory cache, `buildOverview` has no real asynchronous gap, so each build settles
  before the next request is read off its socket. A unit test with a deferred promise could not
  show that.
- **Measured** on a separate HTTP server (port 4199, this branch's built `overview.js`, not the
  live Tower), with 8 concurrent `/api/overview` requests for the heaviest workspace (`shannon`)
  and a prober every 15 ms:

  | | Builds per burst | Probe p99 |
  |---|---|---|
  | Single-flight (as planned) | 8 | 136 to 166 ms (plan baseline 151 ms) |
  | 1 s shared build, dropped before each burst as on a broadcast | 1 | 13 to 17 ms |
- **What replaced it:**
  - A build for the same workspace and active set is shared while in flight and for
    `SHARED_BUILD_REUSE_MS` (1 s) after it settles.
  - Every shared build is dropped by `invalidate()` and on every `overview-changed` broadcast
    (`tower-server.ts` `broadcastNotification` → `dropSharedOverviewBuilds()`). So the refetch a
    broadcast triggers always builds from state after the change, including changes that
    broadcast without invalidating (held mail).
  - A rejected build is never shared afterwards. The map is pruned on every request, so it holds
    only builds in flight or inside the window.
  - Per-request facts (`lastDataAt`, `agentState`, `architects`) are still applied per request,
    on per-caller copies of the top level and the builder rows.
- **Freshness bound:** a served build is at most 1 s old. Anything Tower broadcasts is visible on
  the next request after the broadcast.
- **Tests:**
  - unit tests in `overview.test.ts` (sharing window, rejection, bounded map, no aliasing);
  - an end-to-end test, `bugfix-2036-shared-overview-build.e2e.test.ts`, against a spawned
    isolated Tower: a change is hidden inside the window, then visible right after
    `POST /api/notify`. With the drop line removed from `dist`, that test fails.

## Files to Change

- `packages/codev/src/agent-farm/servers/agent-state/store.ts:55-58, 171-180` — `timestampOnly` on
  the change payload.
- `packages/codev/src/agent-farm/servers/agent-state/broadcast.ts` — two lanes: 500 ms transitions,
  30 s timestamp-only throttle, transition cancels pending timestamp.
- `packages/codev/src/agent-farm/servers/tower-server.ts:445-458` — comment only, if the wiring
  shape is unchanged.
- `packages/types/src/agent-state.ts:50-52` — doc on `activityAt`: refreshed to clients within
  about 30 s.
- `packages/sdk/src/node/workspace-path.ts` + `packages/sdk/package.json` exports — new,
  `resolveWorkspaceIdentity` (client copy of the identity rule, `null` on error).
- `packages/sdk/src/builder-helpers.ts` — export `architectAttentionState(a, now)` (thin wrapper over
  the existing private `classifyServedState`, the classifier `deriveAttention` already uses).
- `packages/codev/src/agent-farm/utils/__tests__/` — new parity test pinning
  `resolveWorkspaceIdentity` to `normalizeWorkspacePath` / `workspaceKey`.
- `apps/vscode/src/sse-workspace-scope.ts` — new, `WorkspaceScope`: memoized own and envelope
  identities, fail-open rule.
- `apps/vscode/src/views/overview-signature.ts` — new, volatile-field-free payload plus classified
  attention per builder and architect.
- `apps/vscode/src/views/overview-data.ts` — scope filter, leading+trailing throttle,
  signature-gated fire.
- `apps/vscode/src/views/tower-cache.ts` — targeted per-workspace refetch, per-workspace
  last-write-wins, debounce max-wait, signature-gated fire.
- `packages/codev/src/agent-farm/servers/overview.ts` (`OverviewCache.getOverview`) and
  `tower-routes.ts` (`handleOverview`, ~1644-1720) — single-flight per workspace + active set, with
  per-request copy before enrichment.
- `apps/vscode/src/views/status.ts:12` — ignore `overview-changed`.
- `apps/vscode/src/views/expanded-builder-refresher.ts` — new, the shared expanded-row timer.
- `apps/vscode/src/views/builders.ts`, `apps/vscode/src/views/cockpit.ts`, `extension.ts` (where
  both tree views are created) — wire the refresher into both act-mode hosts.
- `apps/vscode/src/views/builder-diff-cache.ts:117-142` — in-flight dedupe.
- `apps/vscode/src/sse-client.ts:7-13` — comment.
- Tests alongside each (below).

## Risks & Alternatives Considered

- **Risk: a window's own events filtered out**, which would freeze the sidebar. Prevented by
  construction rather than mitigated: an event is dropped only when **both** paths resolve without
  error and the identities differ, so any doubt refetches (Proposed Change, fail-open). The worst
  case for a mis-spelled or unresolvable path is extra refetches. The parity test pins the
  identity rule to Tower's for existing paths.
- **Risk: a time-derived state goes stale.** The working/waiting/idle flips are in the signature
  through the classifiers, so they fire on the next refetch. Only the minute-granular `[elapsed]`
  text relies on the 60 s fire-anyway rule, which matches today's guaranteed bound.
- **Risk: a consumer depends on per-call broadcasts.** Grepped: `activityAt` is read only by the
  SDK staleness check; `idleMs` by nothing in the extension or SDK.
- **Web dashboard, confirmed:** `apps/web/src/hooks/useOverview.ts` refetches `/api/overview` on
  every SSE event (`useSSE(poll)`) and on a 2.5 s poll. It reads none of `idleMs`, `lastDataAt` or
  `activityAt` per event. (`OpenFilesShellsSection.tsx`'s `lastDataAt` is a shell terminal's
  numeric field from another endpoint, not the overview's.) It gets fewer refetches from the Tower
  half and needs no change. Its own `JSON.stringify` equality check is defeated by `idleMs` in the
  same way. That is noted, not fixed: its 2.5 s poll is a separate cost from this issue's.
- **Alternative: full suppression of timestamp-only broadcasts.** Rejected for constraint 1:
  freshness would depend on each client's poll, unbounded when it is off.
- **Alternative: have Tower drop `idleMs` and the timestamps from the payload.** Rejected: a wire
  change other consumers may read; out of scope.
- **Alternative: scope the SSE stream server-side (per-workspace subscription).** Better long term,
  but it changes the `/api/events` contract for every client and the fleet cache needs all
  workspaces anyway. Client-side filtering gets the same effect here.
- **Follow-up (not in this PR): the overview build's synchronous cost.** Profile above:
  - forge/codev config re-read about four times per request (~44%);
  - builder discovery (~30%);
  - artifact directories scanned twice (~15%).

  19 ms per call for a large workspace, all on Tower's event loop. Fixing it means memoizing
  `loadCodevConfig` (shared with the CLI, so config-freshness semantics change everywhere) and
  caching builder discovery against `status.yaml` changes. That is not small and touches another
  subsystem. I'll ask the architect to file it with the profile attached; the raw `.cpuprofile`
  and probe scripts go in the PR description.
- **Risk: single-flight serves a shared object that a request mutates.** Mitigated by copying the
  per-request rows before enrichment, and tested: two concurrent requests with different
  `lastDataAt` sessions each see their own.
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
- `overview-data` tests:
  - An event for another workspace does not fetch; an unscoped event and an own-workspace event do.
  - A burst fetches once immediately plus one trailing.
  - A refetch differing only in `idleMs`/`lastDataAt`/`activityAt` does not fire.
  - A change to `agentState.state` fires.
  - **A refetch that moves only `lastDataAt` across the 5 min threshold** (a builder with no served
    state, as a codex/agy agent has) **fires**, because its classified attention changed.
  - **A change to `pendingPRs` fires, and so does a change to `errors.prs`** (constraint 2,
    asserted through `PullRequestsProvider.onDidChangeTreeData`).
  - A volatile-only change fires once 60 s have passed.
- **#916 regression through the throttle** (`overview-data` tests, named for #916):
  - Three events, with a slow first fetch, end with the last server state committed and fired.
  - An event arriving while the leading fetch is in flight, and one arriving late in the window,
    each produce a trailing fetch that starts after that event.
- `tower-cache` tests:
  - An unchanged fleet does not fire; a changed attention or overview does.
  - A scoped event for a fleet workspace calls `getOverview(thatPath)` once, and neither
    `listWorkspaces` nor the other workspaces' fetches.
  - A scoped event for an unknown workspace, an unscoped event, and the poll each do the full
    fan-out.
  - Scoped plus unscoped events in one window give one full fan-out.
  - A scoped event for a fleet workspace that is **dormant** does the full fan-out, and the
    started workspace shows active after it (start direction).
  - A targeted fetch returning `null` keeps last-known-good and triggers exactly one full fan-out,
    after which the stopped workspace shows dormant (stop direction).
  - **Mixed landing:** a slow full fan-out, then a fast targeted landing for workspace W, then the
    fan-out lands. W shows the targeted overview and attention; the list shows the fan-out's
    membership and `active` flags.
  - Two overlapping full fan-outs: the older list landing last does not overwrite the newer list.
  - The empty-list guard is evaluated against the list held at commit time.
  - A failed targeted fetch keeps last-known-good.
  - **Sustained events every 100 ms for 3 s** (fake timers) produce a refresh at least once per
    second, not zero.
- Tower single-flight tests (`overview` / route tests):
  - Concurrent requests for one workspace call the build once.
  - Different workspaces, or a different active set, build separately.
  - A request after the shared build settles starts a new one.
  - Per-request enrichment does not leak between requests that share a build.
- `builder-diff-cache` test: two concurrent misses share one `getBuilderChanges` call.
- `expanded-builder-refresher` tests:
  - An expanded, visible builder row gets a targeted refresh every 15 s.
  - None when the row is collapsed or the view is hidden.
  - The timer stops on `dispose()`, and when the row's builder leaves the overview.
  - Wired from both the Agents view and the Cockpit's act-mode tree.
- `sse-workspace-scope` tests:
  - A different, resolvable workspace is skipped.
  - Each fail-open case refetches: unparseable envelope, no `workspace`, window without a
    workspace, the envelope path failing to resolve, the window path failing to resolve.
  - The resolver is called once per distinct envelope string and once per own-path change, not per
    event (spy on the resolver).
- `builder-helpers` test: `architectAttentionState` matches `deriveAttention`'s architect items.
- Parity test (`packages/codev`): symlink, trailing slash, `.`/`..`, and Windows drive and
  component case give the same answer from `resolveWorkspaceIdentity` and from Tower's
  `normalizeWorkspacePath` / `workspaceKey`. A non-existent path gives `null` on the client (the
  intentional divergence).

**Windows (path handling)**

- The PR dispatches the on-demand workflow on the branch and links the run:
  `gh workflow run windows.yml --ref builder/pir-2036 -f purpose='#2036 workspace-path parity for the SSE scope filter' -f suites=true`.
- **Targeted-path assertion on Windows.** A spelling mismatch between the fleet and the envelope
  would silently disable the targeted path. The fan-out fallback hides it, so no functional test
  would notice. One assertion runs on the Windows workflow: a `packages/codev` route-level test
  checks that the `workspace` Tower puts on an agent-state `overview-changed` envelope is
  string-equal to that workspace's `path` in `GET /api/workspaces`. It drives one lifecycle report
  through the real route, and uses a path given with a lower-case drive letter on Windows. It runs
  in the `suites=true` codev unit job. The matching apps/vscode unit test asserts that a scoped
  event whose string equals a fleet path takes the targeted path. Together they show the
  optimisation is reachable on Windows.
- The PR states what that run covers. With `suites=true` it runs the `packages/sdk`, `packages/core`
  and `packages/codev` unit suites on native Windows. That covers `resolveWorkspaceIdentity` and the
  parity test against real `realpathSync.native` and drive case. Of `apps/vscode` it runs only
  `workspace-views-security.test.ts`, so it does **not** run the `sse-workspace-scope` or
  overview-cache units, and nothing drives an extension host or a live window's SSE path on
  Windows. Those run on Linux/macOS CI with a mocked `vscode`.

**Tower stall and keystroke latency (dev-approval evidence)**

Measured with the architect's shared harness, `/Users/amrmohamed/codev-latency-harness/`, so
before and after are taken the same way. **"Before" is already recorded** in `before-rtt0.json` and
`before-rtt150.json` (Tower as installed 2026-12-02, codev-vscode 3.3.8, IDE server 1.2.0) and is
not re-measured. Nothing here runs until the owner gives the go at dev-approval.

- **Cells**, in this order: off, 2/s, 6/s, off.
  - 3 s warm-up per cell.
  - Events are `POST /api/notify` `overview-changed` with `workspace` set:
    - at 2/s, all name codev-ide;
    - at 6/s, they rotate over codev-ide, codev and kidscanspell.
  - Each cell records the `overview-changed` count actually seen on `/api/events`
    (`eventsPerSec`), so ambient agent events show up.
- **Runs:**
  - `node tower-probe.cjs`: `GET /api/workspaces` every 15 ms for 12 s per cell; n / p50 / p90 /
    p99 / max / over-50 ms.
  - `node measure.cjs 0 0 <abs>/after-rtt0.json` and `node measure.cjs 75 30
    <abs>/after-rtt150.json` (75 ms each way = 150 ms RTT). Each is one blocking command of about
    4 minutes, so my own tool calls add no events to the "off" cells.
  - Outputs go outside the repo.
- **Per cell** (`measure.cjs`):
  - 80 keystrokes in a Tower-relayed Codev shell;
  - 40 in the integrated terminal;
  - 25 wheel and 25 key steps in `less`;
  - 120 wheel steps over scrollback;
  - 6 quick-open + file-open pairs.
- **Headline comparison** (before → after): Tower probe p99/max, and Codev-shell keystroke
  p50/p90/mean at RTT 0 and p90/max at RTT 150, for the off and 2/s cells.
  - Also the integrated terminal and file open as controls; they should be unchanged.
- **Like for like.** At run time, record:
  - established TCP connections to Tower (`lsof -nP -iTCP:4100 -sTCP:ESTABLISHED | grep -c node`;
    the baseline had 38);
  - active workspaces (baseline 7);
  - the extension and IDE-server versions.

  Then put them beside the baseline's in the PR.
- **What must change for the "after" run** (an owner decision at dev-approval):
  - Tower on :4100 must be **this branch's** build, which is a Tower restart.
  - The extension in **every** connected window must be this branch's build: the IDE server's
    installed extension, and any desktop editor windows counted in the 38 connections. The stall
    is the sum of every window's fan-out, so one old-build window would keep doing a full fan-out
    per event and blur the result. The PR states which windows ran which build.
  - Nothing else changes: the Playwright 1.59.1 path under this repo's `node_modules` (with its
    Chromium in `~/Library/Caches/ms-playwright`), ports 4100 and 8200 (`/ide` base), `STORM_WS`,
    and the codev-ide folder all stay as they are, for comparability. If any of them has moved by
    then, I'll edit a copy outside the repo and say so.
- **What to expect, so the result is read correctly:**
  - The synthetic events are scoped `overview-changed` notifications, not agent-state reports, so
    they bypass the Tower broadcast split. They measure the extension and single-flight halves:
    every window does a targeted codev-ide refetch (one ~8 ms overview, shared by single-flight)
    instead of a 7-workspace fan-out.
  - **The 6/s "after" cell may show a small periodic stall where "before" showed none.** Before,
    the fleet debounce was starved at 6/s, so nothing refetched at all (the defect). After, the
    1 s max-wait refreshes once a second. That is the fix working, not a regression.
  - The agent-state reduction (Tower split) is measured separately: the `/api/events`
    `overview-changed` count over 3 minutes with real agents working, before and after.
- **Credentials and cleanup:**
  - The scripts read `~/.agent-farm/local-key` and `~/.agent-farm/ide-connection-token` at run
    time. Those values are never printed, copied or committed.
  - If an adapted copy goes into the PR, it reads the same files at run time and carries no key.
  - The `?tkn=` URL stays confined to `measure.cjs`'s throwaway headless profile.
  - After each `measure.cjs` run, delete the Codev shell it created
    (`DELETE /api/terminals/<terminalId>`, id from
    `/workspace/<base64url path>/api/state` → `utils`), and stop the extension host the IDE server
    kept alive for it.

- **After the run, which dial to turn** (added at integration review): not `SHARED_BUILD_REUSE_MS`. Shared builds are dropped on every broadcast, and each window's 20 s poll runs on its own phase, so on a multi-workspace Tower the poll rarely shares a build whatever the window. The remaining per-event and per-poll cost is the build itself, which is #2038.

**Manual, real Tower, browser (the dev-approval check)**

1. Build and run Tower from this worktree; open the web Codev IDE on this workspace and a second
   workspace; get at least two agents working. Include a codex or agy builder if one is available:
   it has no lifecycle reporter, so its working/waiting flip goes through `lastDataAt` alone (the
   path the classified-attention signature protects). Check that its row still turns to waiting
   after 5 min of silence without waiting for the 60 s rule.
2. Before/after event count: `curl -N` `/api/events` for 3 min, count `overview-changed` by
   workspace, with the same agents and a comparable workload, on `main`'s Tower and on this
   branch. Record both in the PR.
3. Watch the sidebar while agents run tool calls: no progress bar under Agents, no sync badge on
   the Codev icon, except at a real change.
4. Trigger a needs-input (a permission prompt) and a turn end: the row changes within about a
   second, as today.
5. Expand a builder row while its agent edits files: the file list updates within about 15 s.
6. Playwright screenshots of the idle sidebar with agents working, per the testing guide.
