# Phase 3, iteration 1: responses to review

## Codex (REQUEST_CHANGES): the tunneled IDE check is a network call under R13

**Accepted in part, by the architect's ruling; the spec is amended, and the check is now held.**

Codex is right that through Codev Cloud `GET /api/site/agents` ran `isPortAccepting`, a loopback TCP
connect to the IDE server's recorded port with a 1 s timeout, on every request. The budget test timed
only `readSiteAgents`, so it did not cover that.

I took this to the architect, as it is a reading of the spec. The ruling: R13's "make no network call"
meant no call off this machine (the forge, the cloud). A loopback check of the IDE's port is not that,
and #1914's guard is worth keeping: through the cloud a dead IDE server cannot be restarted, so without
the check the first click would fail. The condition: the agents read runs on every event and on a
backstop, so the check's answer must be held for a short time, and a dead port must cost its 1 s
timeout at most once per period, never once per read.

What changed:

- **Spec, R13**: now "spawn no process and make no call off this machine", plus one allowed loopback
  check of the IDE's port, for tunneled requests only, its answer held for about 10 s. The amendment
  names the ruling. Plan phase 3 gains the matching line and acceptance item.
- **`ide-server.ts`**:
  - `HeldPortCheck` holds a port check's answer for `SITE_IDE_PROBE_TTL_MS` (10 s) after it settles,
    for one port at a time. Callers while it is in flight join it; another port is checked afresh; a
    check that throws is not held.
  - `siteIdeAvailability(viaTunnel)` is what the route now calls. It is `ideAvailabilityWithReason`
    with that held check.
  - `ideAvailabilityWithReason` takes the port check as a parameter, defaulting to `isPortAccepting`.
  - `/api/status` keeps its own unheld check (#1914), unchanged.
- **Tests**:
  - `HeldPortCheck` (injected check and clock): ten concurrent calls make one check; the answer is
    reused up to 10 s after it settles and checked again at 10 s; another port is checked afresh; a
    throwing check is not held.
  - **The complete tunneled report path**, over a real socket with a dead recorded port:
    `siteAgentsReport` with `siteIdeAvailability(true)`, ten concurrent reports and then ten more, each
    after the shared build is dropped as a broadcast does, makes exactly one `net.Socket.connect`.
    Locally, the report makes none.
  - The reasons, with no connect locally and exactly one per call unheld through the tunnel, are in
    the #1914 test file. The route test checks that the route passes the tunnel header through to
    `siteIdeAvailability`.

The build itself (`readSiteAgents`) still makes no network call and spawns no process; the budget test
asserts that, as before.

## Claude (APPROVE): suggestions, both taken

1. **An unreadable `.builders/` also hid the workspace's live architects.** Fixed: discovery has its
   own `try`. Its failure is the workspace's `error`, and the architects are still listed. A failure
   to read the terminals still gives no agents, since without them neither list is known. Tests cover
   both cases.
2. **`SiteArchitectRow.tabId`'s doc said "`architect` for `main`".** Fixed: it now states the
   dashboard's rule (the first architect listed is `architect`, the rest `architect:<name>`) and says to
   use the id as given.
3. **Rehydration outside the timed budget.** Noted in the thread already. It is also what `getInstances`
   does per workspace for `/api/status`. The review will say so.
4. **`progress` on the row.** Kept, as the plan lists it. Phase 6 will build the plan-phase chip from
   `planPhases` and `phase`, not from `progress`.
