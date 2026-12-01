# pir-2036 thread

## Plan phase (2026-12-02)
- Traced the chain: store counts reportedAt-only as change -> 500ms per-workspace overview-changed -> every window refetches and fires unconditionally.
- Surprise: the issue's "skip fire when overview equals cache" cannot work as stated. Live /api/overview diffed 10 s apart: `idleMs` moves on EVERY request, `lastDataAt` on PTY output, `agentState.activityAt` per report. Plan uses a volatile-field-free signature + a 60 s fire-anyway rule for time-derived labels.
- vscode architect's three constraints folded in: activityAt via 30 s timestamp-only throttle (worst case 30.5 s); PR view still fires on pendingPRs/errors changes (tested); expanded builder rows get a targeted 15 s timer.
