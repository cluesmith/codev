# PIR Review: Stop per-tool-call sidebar refetch and redraw; stop the overview fan-out stalling Tower

Fixes #2036

## Evidence: what is proven and what is not

**No "after" measurement has been taken on a real Tower with this branch's build in every window.** The latency harness has not been run against this branch, and Tower has not been restarted. Both need the owner's explicit go, and that go has not been given. So this PR does **not** prove:

- the keystroke-echo improvement in a Tower-relayed shell;
- the probe p99 on the live Tower;
- that the progress bar and sync badge are gone in a real web IDE session.

What **is** proven:

- **Unit and integration tests**, plus a new end-to-end test against a spawned, isolated Tower (`bugfix-2036-shared-overview-build.e2e.test.ts`). Removing the broadcast drop line from `dist` makes the end-to-end test fail.
- **The stall's cause, profiled on the live Tower with read-only GETs.** Probe p99 grew linearly with simulated windows each refetching the whole fleet: 48 / 86 / 118 / 197 ms for 1 / 2 / 4 / 8 windows.
- **A CPU profile of the overview build**, run in a separate process: the cost is synchronous filesystem work on Tower's event loop.
- **A separate-process server burst** (port 4199, this branch's built `overview.js`, not the live Tower), 8 concurrent `/api/overview` requests for the heaviest workspace:
  - single-flight as planned: 8 builds, probe p99 136 to 166 ms;
  - this PR's 1 s shared build: 1 build, probe p99 13 to 17 ms.

  This measures one Tower-side piece in isolation. It is **not** the end-to-end result.

The "before" baseline for the end-to-end run already exists (the architect's harness, `before-rtt0.json` and `before-rtt150.json`). The "after" run is described under How to Test Locally.

## Summary

Every agent tool call made Tower broadcast `overview-changed`, and every window of every workspace then refetched and redrew every Codev tree. In the web IDE that kept the progress bar and sync badge permanently lit.

Each event's fleet refresh also made every window fetch every active workspace's overview. Tower builds each overview with synchronous filesystem reads, so every event stalled Tower's event loop by about 200 ms, and with it every Tower-relayed terminal.

**Tower half:**
- A report that moves only the report time is broadcast at most once per 30 s. Real state changes are still broadcast within 500 ms.
- A finished overview build is shared for 1 s across requests, and dropped on every broadcast.

**Extension half:**
- The overview cache ignores other workspaces' events, throttles the rest, and redraws only when what it displays changed.
- The fleet cache refetches only the workspace an event names, and its debounce has a 1 s cap.
- The Status view keeps only its CLI and Tower rows (owner decision) and no longer asks Tower anything.
- An expanded builder row refreshes its own file list on a 15 s timer.

## Deviation from the approved plan

**The Tower single-flight was replaced by a 1 s shared build that is dropped on every broadcast.**

- **Why:** the architect asked whether single-flight ever engages on a real server. It does not. With the forge sections served from memory, the build has no real asynchronous gap, so each request's build finishes before the next request is read. The separate-process burst showed 8 builds and ~150 ms p99.
- **What replaced it:**
  - A build is shared while in flight and for `SHARED_BUILD_REUSE_MS` (1 s) after it finishes.
  - `invalidate()` and every `overview-changed` broadcast drop it (`broadcastNotification` → `dropSharedOverviewBuilds()`).
  - A failed build is never reused, and the store is pruned on every request.
  - Each caller gets its own copy of the parts it enriches.
- **Measured:** 1 build and ~14 ms p99.
- The plan file records this under "Deviation from the approved plan".

## User-facing removal: the Status view's Tunnel and Cron rows (owner decision)

The Codev sidebar's **Status** view no longer shows the **Tunnel** and **Cron** rows. It keeps:
- the **Codev CLI** row, with its recheck button and the running-Tower tooltip;
- the **Tower** connection row;
- the view's Reconnect button.

The same information is on the command line: `afx tower status` shows the Tower and cloud (tunnel) connection, and `afx cron list` lists cron tasks. The tunnel and cron commands themselves are unchanged.

With no Tower-backed rows left, the view makes no Tower request and subscribes to no SSE event. It redraws only on a connection state change or a CLI-check change. That replaces the earlier caveat that those rows could go stale indefinitely once they stopped refreshing on every agent tool call.

**Changelog:** this needs an entry in the extension changelog (`apps/vscode/CHANGELOG.md`) and in the release notes.

## Follow-up

The per-build cost itself is left to **#2038**: roughly 20 ms for a large workspace, all synchronous on Tower's event loop. Measured on `shannon`:
- ~44%: `loadCodevConfig` and the protocol JSON re-read about four times per request;
- ~30%: `discoverBuilders`;
- ~15%: the specs, plans and reviews directories scanned twice.

## Architect integration review: what changed

1. **Shared builds are dropped on every broadcast, not only `overview-changed`.** Clients refetch on every event type, so a refetch right after `builder-spawned` or `architects-updated` could otherwise get a build from before it. The drop is not scoped to the event's workspace, because a shared build is keyed by the requesting window's spelling. The e2e test now also sends `builder-spawned` and checks the next response is fresh.
   - The extension's direct `overviewCache.refresh()` calls:
     - the poll tick, the resume-on-visible refresh and the on-connect refresh are timers or reconnects, not mutations;
     - `codev.refreshOverview` and `codev.cockpit.refresh` are manual refreshes, at most 1 s behind;
     - the Work panel's Refresh calls `POST /api/overview/refresh` first, which invalidates and broadcasts;
     - after a workspace activate or deactivate, the fleet's `refresh()` re-reads `/api/workspaces`, which is never shared, and a changed active set is a new build key.
     - `commands/cleanup.ts`, after `afx cleanup`: `afx cleanup` itself invalidates Tower's overview and broadcasts `overview-changed`, which drops shared builds. The removed builder also leaves the active-builder set, which is part of the shared-build key. Noted at the site.
     - `commands/approve.ts`, two sites after `relayApproval`: the relay only sends the architect a message, and the gate stays pending until the architect runs `porch approve`, whose broadcast refreshes the views. A build up to 1 s old can't be staler than this refresh. Noted at both sites.
   - Every Tower mutation that changes the overview build broadcasts, or invalidates and then broadcasts. An edit made outside Tower (a `status.yaml` changed by hand) shows within 1 s.
2. **A builder row that VS Code restores as expanded now gets the timer.** A `getChildren(builderRow)` call counts as evidence that the row is expanded (`childrenRequested`), in both hosts. Tested.
3. **Held-mail broadcasts carry their workspace** wherever the caller has it in hand: hold, scheduled, send-held, dismiss, release, owner notices, notices to senders, and every held-set change in the delivery path (`onHeldStateChange(workspacePath)`). These stay unscoped because they are global: `POST /api/overview/refresh` (porch's whole-cache invalidation), dismissing a message queued for a peer, the drainer tick's escalation sweep (spans workspaces), and `notifyHeldStateChanged` (a remote message was stored).
4. **The signature is guarded against a new volatile field.** The list now lives in the sdk as `OVERVIEW_VOLATILE_FIELDS` and the extension imports it. A unit test with a builder row, and the e2e test over two real responses from an isolated Tower, both assert that consecutive builds of an unchanged workspace differ only in those fields. Limit: the isolated Tower has no live builder sessions, so the e2e test covers top-level fields, and the unit test covers builder rows.
5. **macOS case variants: real, fixed.** On macOS, Node's JS `realpathSync` keeps the caller's casing (`…/REPOS/…` stays `…/REPOS/…`), while `realpathSync.native` returns the on-disk casing. Tower keys agent-state events through the JS realpath. A window opened through a case variant would therefore have ignored its own events. `resolveWorkspaceIdentity` now uses `realpathSync.native` on every platform (case-folded on Windows). The parity test now asserts that the client never says "different" where Tower says "same", gives equal answers except for letter case, and treats case variants as the same folder on a case-insensitive filesystem.
6. **The fallback is observable.** When an event names a workspace that even a full fan-out does not list, the fleet cache writes one line per workspace to the Codev output channel.
7. **Windows on the final head:** the earlier run on `a27abf9` passed every job. Re-run on the final head; see the PR comments.

**Round 2:**
- The `refresh()` audit now includes cleanup and approve (above).
- **Hung builds:** an in-flight shared build is joined for at most `SHARED_BUILD_INFLIGHT_LIMIT_MS` (10 s), so a build that never settles cannot capture later requests. Tested.
- **macOS case variants in the parity test:** on a case-insensitive POSIX volume, Tower's two spellings can differ by case (#1870). The test now pins that the client identity still folds them. The cost is a logged full fan-out, never a window ignoring its own events.
- **Comments:** the two misleading ones (the expanded-row interval, the fallback rule, since replaced, see below) are corrected, and the Cockpit's `builderExists` is documented as this-workspace-only by design.
- **Changelog:** written by the architect on `docs/vscode-changelog` at merge, not in this PR.

**Owner's manual check (web IDE, branch build): the spinner still cycled.** With a builder row expanded several folders deep, the Agents view's progress bar and the sync badge came back every few seconds and then settled. There were two causes, both in this PR, and both are fixed:
- **The expanded-row timer refreshed the row on every tick**, about every 16 s. VS Code then re-queried the row and every expanded folder under it, each a round trip in the web IDE. It now reads the builder's file list off-tree, through the diff cache, and refreshes the row only when that list changed. The baseline is recorded at expansion, so a change made while the view was hidden still shows. The diff cache's decoration event also fires only for URIs whose decoration changed.
- **The 60 s fallback redrew the whole tree** whenever volatile fields had moved, which while agents work is always. The signature now carries what the rows display from the clock: each builder's row label with its `[elapsed]` badge, each architect's state, and the attention ages. So a redraw happens when displayed text changes: once a minute while a row shows a minute badge, never while everything is just working. The fallback is now 10 minutes.
- **Accepted cosmetic limits** (vscode seat): the change check does not carry the backlog's age column (hour-granular in an issue's first day, then days) or its `[new]` marker, and not the Code Review panel's sent-comment ages. Those can now be up to 10 minutes late, and they still update on any redraw.
- A builder row hidden and shown again checks its file list at once, rather than on the next tick.

Small items: the SSE handler argument is `({ data })` in all three files; both `attachView` callers own the returned refresher; `unshared()` is shared in `src/__tests__/helpers/`.

## Files Changed

- `apps/vscode/src/__tests__/builder-diff-cache-inflight.test.ts` (+53 / -0)
- `apps/vscode/src/__tests__/expanded-builder-refresher.test.ts` (+177 / -0)
- `apps/vscode/src/__tests__/overview-cache-2036.test.ts` (+269 / -0)
- `apps/vscode/src/__tests__/overview-cache.test.ts` (+3 / -3)
- `apps/vscode/src/__tests__/sse-workspace-scope.test.ts` (+66 / -0)
- `apps/vscode/src/__tests__/status-view.test.ts` (+60 / -0)
- `apps/vscode/src/__tests__/tower-cache-2036.test.ts` (+265 / -0)
- `apps/vscode/src/__tests__/tower-cache.test.ts` (+3 / -3)
- `apps/vscode/src/commands/approve.ts` (+6 / -0)
- `apps/vscode/src/commands/cleanup.ts` (+4 / -1)
- `apps/vscode/src/extension.ts` (+3 / -1)
- `apps/vscode/src/sse-client.ts` (+5 / -2)
- `apps/vscode/src/sse-envelope.ts` (+2 / -0)
- `apps/vscode/src/sse-workspace-scope.ts` (+67 / -0)
- `apps/vscode/src/views/builder-diff-cache.ts` (+25 / -5)
- `apps/vscode/src/views/builders.ts` (+24 / -4)
- `apps/vscode/src/views/cockpit.ts` (+25 / -0)
- `apps/vscode/src/views/expanded-builder-refresher.ts` (+141 / -0)
- `apps/vscode/src/views/overview-data.ts` (+74 / -4)
- `apps/vscode/src/views/overview-signature.ts` (+31 / -0)
- `apps/vscode/src/views/status.ts` (+13 / -45)
- `apps/vscode/src/views/tower-cache.ts` (+211 / -47)
- `codev/plans/2036-sidebar-refetches-and-redraws-.md` (+599 / -0)
- `codev/resources/arch.md` (+4 / -2)
- `codev/resources/lessons-learned.md` (+4 / -0)
- `codev/reviews/2036-sidebar-refetches-and-redraws-.md` (+375 / -0)
- `codev/state/pir-2036_thread.md` (+34 / -0)
- `packages/codev/src/__tests__/bugfix-2036-workspace-identity-parity.test.ts` (+128 / -0)
- `packages/codev/src/__tests__/helpers/json-diff-keys.ts` (+20 / -0)
- `packages/codev/src/__tests__/helpers/overview-cache-unshared.ts` (+14 / -0)
- `packages/codev/src/__tests__/spec-1647-overview-plan.test.ts` (+6 / -3)
- `packages/codev/src/agent-farm/__tests__/bugfix-2036-shared-overview-build.e2e.test.ts` (+139 / -0)
- `packages/codev/src/agent-farm/__tests__/inbox-routes.test.ts` (+3 / -2)
- `packages/codev/src/agent-farm/__tests__/overview.test.ts` (+144 / -0)
- `packages/codev/src/agent-farm/__tests__/spec-1647-overview-bundle-cache.test.ts` (+22 / -19)
- `packages/codev/src/agent-farm/servers/__tests__/overview-agent-state.test.ts` (+1 / -1)
- `packages/codev/src/agent-farm/servers/agent-state/__tests__/broadcast.test.ts` (+85 / -2)
- `packages/codev/src/agent-farm/servers/agent-state/__tests__/store.test.ts` (+26 / -2)
- `packages/codev/src/agent-farm/servers/agent-state/broadcast.ts` (+66 / -17)
- `packages/codev/src/agent-farm/servers/agent-state/store.ts` (+12 / -4)
- `packages/codev/src/agent-farm/servers/cron-delivery.ts` (+1 / -1)
- `packages/codev/src/agent-farm/servers/mailbox-delivery.ts` (+9 / -7)
- `packages/codev/src/agent-farm/servers/mailbox-wiring.ts` (+7 / -5)
- `packages/codev/src/agent-farm/servers/overview.ts` (+101 / -1)
- `packages/codev/src/agent-farm/servers/tower-routes.ts` (+18 / -6)
- `packages/codev/src/agent-farm/servers/tower-server.ts` (+10 / -3)
- `packages/sdk/package.json` (+4 / -0)
- `packages/sdk/src/__tests__/builder-helpers.test.ts` (+20 / -0)
- `packages/sdk/src/__tests__/workspace-identity.test.ts` (+39 / -0)
- `packages/sdk/src/builder-helpers.ts` (+22 / -1)
- `packages/sdk/src/node/workspace-path.ts` (+42 / -0)
- `packages/types/src/agent-state.ts` (+5 / -0)

## Commits

- `0870fa5c9` [PIR #2036] Review and plan: integration review round 2
- `54d68aee4` [PIR #2036] Tower: bound how long an in-flight build is shared; pin macOS case-variant spellings in the parity test
- `4dab29f63` [PIR #2036] vscode: record the refresh() audit at approve/cleanup; correct two comments; note Cockpit timer scope
- `53e2d7e78` [PIR #2036] sdk test: expect the native real path (Windows expands 8.3 names)
- `408418db9` [PIR #2036] Review: refresh file and commit lists
- `36e5ecc98` [PIR #2036] Review: integration-review changes and the Status rows removal
- `3733464b2` [PIR #2036] Share the unshared() test helper
- `144e22c37` [PIR #2036] vscode: remove the Status view's Tunnel and Cron rows (owner decision)
- `eb3af59ec` [PIR #2036] vscode: restored expansion starts the row timer; log an unmatched fleet spelling; one SSE handler style
- `fbad24f0c` [PIR #2036] sdk: workspace identity via native realpath, so macOS case variants never fail closed
- `2fdfccdd2` [PIR #2036] Tower: scope held-mail overview-changed broadcasts to their workspace
- `3cd8dbbcf` [PIR #2036] Tower: drop shared builds on every broadcast; guard the signature with OVERVIEW_VOLATILE_FIELDS over real responses
- `41484488c` [PIR #2036] Review rebuttal, iteration 1
- `a27abf9ec` [PIR #2036] Expanded-row refresh just past the diff TTL; e2e window check tolerates a loaded runner; consultation notes
- `d1480fb43` [PIR #2036] Review + retrospective
- `dae3b5414` [PIR #2036] Drop the test-only sharedBuildReuseMs option; forge-TTL tests drop shared builds per call
- `26f8fdb20` [PIR #2036] Tower: prune shared builds, never reuse a rejected one; e2e for the broadcast drop; record the plan deviation
- `7d7fe4e0b` [PIR #2036] Tower: share settled overview builds for 1 s, dropped on every overview-changed broadcast
- `5882cad14` [PIR #2036] Thread: implement phase
- `04bd07770` [PIR #2036] vscode: targeted refresh for expanded builder rows; dedupe in-flight diffs
- `200ff67e7` [PIR #2036] vscode: Status tree ignores overview-changed
- `edc034e10` [PIR #2036] vscode: fleet cache refetches only the named workspace, with a max-wait debounce
- `74150a34e` [PIR #2036] vscode: scope, throttle and change-gate the overview cache
- `981143654` [PIR #2036] sdk: export architectAttentionState
- `38834375b` [PIR #2036] sdk: client workspace identity, pinned to Tower's rule by a parity test
- `625d8e110` [PIR #2036] Tower: single-flight concurrent overview builds per workspace
- `f4bcc48a4` [PIR #2036] Tower: broadcast timestamp-only agent-state changes on a 30 s lane
- `a7b87df81` [PIR #2036] Plan revised: test section matches the shared latency harness
- `96bc66f25` [PIR #2036] Plan revised: fleet targeting only for active, list sequence
- `276587eb4` [PIR #2036] Plan revised: profiled Tower stall, fleet targeting, single-flight
- `d89779129` [PIR #2036] Plan revised: architect and vscode-architect review
- `c2a8206d1` [PIR #2036] Plan draft

## Test Results

- `pnpm build`: ✓ pass (porch `build` check)
- `pnpm test` (`packages/codev`): ✓ pass in porch's `tests` check. One local full run hit the known flaky timeout below.
- `apps/vscode`: `pnpm check-types` ✓, `pnpm lint` ✓ (2 warnings already on main), vitest ✓ (2082 tests; 6 new files).
- `packages/sdk`: vitest ✓ (492 tests).
- `packages/codev` agent-farm and `__tests__` suites: ✓ (9092 tests, plus the round 2 additions).
- New end-to-end test: `bugfix-2036-shared-overview-build.e2e.test.ts` ✓ (e2e config).
- Manual: the owner approved dev-approval. No live-Tower "after" measurement has been run (see Evidence).
- Windows: see the workflow run linked in the PR comments.

## Architecture Updates

COLD `codev/resources/arch.md`:
- **Agent State:** the store's broadcast now has two lanes, 500 ms for state changes and 30 s for timestamp-only changes, so `activityAt` is at most about 30.5 s stale.
- **How the overview fetches:** the 1 s shared build, why the in-flight-only version does nothing, and the drop on every broadcast.
- **VS Code Extension:** a paragraph on how the views refresh from Tower events: scope filter, throttle, change signature, fleet single-workspace refetch with sequences and the 1 s cap, the Status view (local state only), and the expanded-row timer, plus the VS Code element-identity gotcha.

No HOT change: none of this changes how a contributor works outside these modules.

## Lessons Learned Updates

COLD `codev/resources/lessons-learned.md`:
- **Testing:** single-flight around synchronous work does nothing on a real server, and a deferred-promise test can't show it. Measure on a real HTTP server in a separate process, and check which process owns a fixed port before trusting a re-run.
- **Architecture:** sample the real payload before "skip the redraw when unchanged". Fields computed per request (`idleMs`) defeat whole-payload equality, so compare a signature without them that still includes the state derived from them.

## Things to Look At During PR Review

- **`apps/vscode/src/views/tower-cache.ts`:**
  - The list sequence and per-workspace sequences: a full refresh takes its list metadata from its own result but keeps a newer single-workspace overview that landed mid-flight.
  - A single-workspace fetch that comes back empty triggers one full refresh.
- **`apps/vscode/src/views/expanded-builder-refresher.ts`:** VS Code ignores `onDidChangeTreeData(staleElement)`, so the hosts pass every rendered child list to `observe()`.
- **`packages/codev/src/agent-farm/servers/overview.ts` `getOverview`:**
  - Freshness rests on the one line in `tower-server.ts` that drops shared builds on every broadcast. The end-to-end test covers that line.
  - The per-caller copy covers the top level and the builder rows, which are the only levels `handleOverview` writes (`lastDataAt`, `agentState`, `architects`).
- **`apps/vscode/src/views/status.ts`:** the Tunnel and Cron rows are removed (see the user-facing removal above).
- **`apps/vscode/src/views/overview-signature.ts`:** the signature leaves out `idleMs`, `lastDataAt` and `activityAt`, and adds each agent's classified state. An agent with no lifecycle reporter (codex, agy) changes state through `lastDataAt` alone.
- **Path parity:** `bugfix-2036-workspace-identity-parity.test.ts` also checks that the workspace spelling on Tower's agent-state events equals the spelling in `/api/workspaces`. If the two drifted, the fleet cache's single-workspace refetch would silently fall back to full refreshes.

## How to Test Locally

- **View diff**: VS Code sidebar → right-click builder pir-2036 → **View Diff**.
- **Run dev**: VS Code sidebar → **Run Dev**, or `afx dev pir-2036`.
- **End-to-end "after" run (needs the owner's go):**
  1. Restart Tower on this branch's build. The restart is the owner's decision.
  2. Install this branch's extension everywhere the 38 baseline connections came from:
     - the IDE server's sidebar;
     - each desktop VS Code or Cursor window, installed with `--force`.

     Because of #2029, temporarily bump `apps/vscode/package.json`'s version first, and don't commit the bump.
  3. Run `tower-probe.cjs`, then `measure.cjs 0 0` and `measure.cjs 75 30`, each as one blocking command.
  4. Record TCP connections and active workspaces. Clean up the leftover shell and the leftover extension host.
  5. Count `overview-changed` events on `/api/events` over 3 minutes with real agents working (include a codex or agy builder if available).
- **What to expect:**
  - The synthetic events bypass the Tower broadcast split, so they measure the extension changes and the shared build.
  - The 6/s cell may show a small once-a-second stall where "before" showed none. Before, the fleet view never refreshed at that rate; that was the defect.

<details><summary>Probe and profile scripts (they read <code>~/.agent-farm/local-key</code> at run time; no key is embedded)</summary>

Fleet fan-out stall probe, against the live Tower, read-only GETs (`probe2.mjs`):

```js
import { readFileSync } from 'node:fs';
import http from 'node:http';
const key = readFileSync(process.env.HOME + '/.agent-farm/local-key', 'utf8').trim();
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const get = (p) => new Promise((res, rej) => { const t = performance.now(); http.get({ host: 'localhost', port: 4100, path: p, headers: { 'codev-tower-key': key }, agent }, r => { let n = 0; const c=[]; r.on('data', d => { n += d.length; c.push(d); }); r.on('end', () => res({ ms: performance.now() - t, bytes: n, body: Buffer.concat(c).toString() })); }).on('error', rej); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const list = JSON.parse((await get('/api/workspaces')).body); const ws = (list.workspaces ?? list).filter(w => w.active);
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
async function trial(label, burst) {
  let stop = false; const lat = [];
  const prober = (async () => { while (!stop) { lat.push((await get('/api/workspaces')).ms); await sleep(15); } })();
  await sleep(500);
  const t = performance.now(); await burst(); const burstMs = performance.now() - t;
  await sleep(500); stop = true; await prober;
  console.log(label.padEnd(36), 'burst', Math.round(burstMs) + 'ms', 'probe p50', pct(lat, .5).toFixed(1), 'p99', pct(lat, .99).toFixed(1), 'max', Math.max(...lat).toFixed(1));
}
const fanout = () => Promise.all([get('/api/workspaces'), ...ws.map(w => get('/api/overview?workspace=' + encodeURIComponent(w.path)))]);
await trial('idle (no burst)', () => sleep(300));
for (const k of [1, 2, 4, 8]) await trial(`fleet fan-out x${k} windows`, () => Promise.all(Array.from({ length: k }, fanout)));
const own = ws.find(w => w.path.endsWith('cluesmith/codev'));
await trial('own overview x8', () => Promise.all(Array.from({ length: 8 }, () => get('/api/overview?workspace=' + encodeURIComponent(own.path)))));
const sh = ws.find(w => w.path.endsWith('shannon'));
await trial('shannon overview x8', () => Promise.all(Array.from({ length: 8 }, () => get('/api/overview?workspace=' + encodeURIComponent(sh.path)))));
await trial('workspaces x8', () => Promise.all(Array.from({ length: 8 }, () => get('/api/workspaces'))));
process.exit(0);
```

Overview build CPU profile, run in a separate process against `main`'s built `dist` (`run.mjs`, run with `node --cpu-prof`, summarized by `sum.py`):

```js
const mod = await import('/Users/amrmohamed/repos/cluesmith/codev/packages/codev/dist/agent-farm/servers/overview.js');
const ws = process.argv[2];
const c = new mod.OverviewCache();
let t = performance.now(); await c.getOverview(ws); console.log('cold', (performance.now() - t).toFixed(1));
const N = 40; t = performance.now();
for (let i = 0; i < N; i++) await c.getOverview(ws);
console.log('warm avg ms', ((performance.now() - t) / N).toFixed(1));
process.exit(0);
```

```python
import json,glob,collections,sys
p=json.load(open(glob.glob(sys.argv[1]+'/*.cpuprofile')[0]))
nodes={n['id']:n for n in p['nodes']}
parent={}
for n in p['nodes']:
  for c in n.get('children',[]): parent[c]=n['id']
dt=collections.Counter()
for sid,d in zip(p['samples'],p['timeDeltas']): dt[sid]+=d
self_=collections.Counter(); incl=collections.Counter()
def name(n):
  cf=n['callFrame']; u=cf['url'].split('/')[-1]; return f"{cf['functionName'] or '(anon)'} {u}:{cf['lineNumber']+1}"
for sid,d in dt.items():
  self_[name(nodes[sid])]+=d
  seen=set(); x=sid
  while x is not None:
    k=name(nodes[x])
    if k not in seen: incl[k]+=d; seen.add(k)
    x=parent.get(x)
tot=sum(dt.values())/1000
print('total ms',round(tot))
print('--- self'); [print(round(v/1000),k) for k,v in self_.most_common(15)]
print('--- inclusive (overview.js / fs)'); [print(round(v/1000),k) for k,v in incl.most_common(60) if 'overview' in k or 'Sync' in k or 'forge' in k.lower() or 'sqlite' in k.lower() or 'yaml' in k.lower()]
```

Separate-process burst, port 4199, this branch's built `overview.js` (`server.mjs` and `client.mjs`):

```js
import http from 'node:http';
const mod = await import('/Users/amrmohamed/repos/cluesmith/codev/.builders/pir-2036/packages/codev/dist/agent-farm/servers/overview.js');
const proto = mod.OverviewCache.prototype;
let builds = 0;
const orig = proto.buildOverview;
proto.buildOverview = function (...a) { builds++; return orig.apply(this, a); };
const cache = new mod.OverviewCache();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/ping') { res.end('ok'); return; }
  if (url.pathname === '/builds') { res.end(String(builds)); return; }
  if (url.pathname === '/reset') { builds = 0; cache.dropSharedBuilds(); res.end('0'); return; }
  if (url.pathname === '/invalidate') { cache.invalidate(); res.end('ok'); return; }
  const data = await cache.getOverview(url.searchParams.get('workspace'));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
});
server.listen(4199, '127.0.0.1', () => console.log('ready'));
```

```js
import http from 'node:http';
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const get = (p) => new Promise((res) => { const t = performance.now(); http.get({ host: '127.0.0.1', port: 4199, path: p, agent }, r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => res({ ms: performance.now() - t, body: Buffer.concat(c).toString() })); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const WS = encodeURIComponent(process.argv[2]);
await get('/api/overview?workspace=' + WS); // warm the forge cache
for (const round of [1, 2, 3]) {
  await get('/reset');
  let stop = false; const lat = [];
  const prober = (async () => { while (!stop) { lat.push((await get('/ping')).ms); await sleep(15); } })();
  await sleep(300);
  await Promise.all(Array.from({ length: 8 }, () => get('/api/overview?workspace=' + WS)));
  await sleep(300); stop = true; await prober;
  const builds = (await get('/builds')).body;
  console.log(`round ${round}: 8 concurrent -> builds=${builds}  probe p50=${pct(lat, .5).toFixed(1)} p99=${pct(lat, .99).toFixed(1)} max=${Math.max(...lat).toFixed(1)}`);
}
process.exit(0);
```

</details>

## 3-Way Consultation (iteration 1)

- **Claude: COMMENT.**
  - *Fixed in this PR:*
    - The expanded-row refresh interval equalled the diff cache's 15 s TTL. The cache stamps an entry after its git work finishes, so every second tick hit the cache and the file list refreshed about every 30 s. `EXPANDED_BUILDER_REFRESH_MS` is now `BUILDER_DIFF_TTL_MS + 1 s`, with a test that pins it above the TTL.
    - The end-to-end test's "hidden inside the window" check now runs only when the second request lands within 900 ms, so a loaded runner can't make it flaky.
  - *Noted, not changed:*
    - `TowerFleetCache.fireIfChanged` re-serialises every workspace's overview on each commit. That is bounded by the 1 s cap, and per-workspace signature caching would be an optimisation.
    - The 20 s fallback poll is still a full fan-out per window, and polls across windows don't coalesce. This predates the PR, and it is the remaining fan-out to look for in the "after" run.
    - A window with no folder fails open and refetches on every event, by design.
    - The `unshared()` test helper appears in both Spec 1647 test files.
    - The Status tree staleness was resolved by the owner: the rows were removed.
- **Codex: REQUEST_CHANGES**, solely because the Windows workflow result was still pending. It was re-dispatched on the final head; the result is posted in the PR comments.
- **Gemini: skipped.** The `agy` CLI exited with code 1, which is non-blocking.

## Flaky Tests

- `packages/codev/src/agent-farm/__tests__/bugfix-1871-cloud-identity.test.ts` › "invalid_api_key after a successful connect marks the config deregistered and stops retrying". It hit `until: timed out` (line 73, called at line 201) once in a full local `pnpm test` run. It passed 3 of 3 runs on its own and passed in porch's `tests` check. It is unrelated to this change (cloud identity). It was left running, and the architect was told.
