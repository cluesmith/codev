# air-2113 thread: reporting the owner's time to Codev Cloud

## 2026-12-08: implement

- Owner approved the build (main-156); the issue is the brief, its contract agreed with the
  service side, plus the architect's comment "Contract details agreed with the service side"
  (answers, bad-row reasons, field limits, key header). Built against both.
- Test vectors first: `packages/codev/src/agent-farm/__tests__/fixtures/owner-time/owner-minutes-vectors.json`,
  20 cases (5 with two Towers summed before the rule), expectations written by hand from R4's text.
  All passed against the existing `ownerMinutes` before anything else changed. Path sent to the
  architect; the service's builder runs the file unchanged.
- Key: sent as the peer calls send it, `authorization: Bearer <api key>`. No change to clear.
- Migration v24 (sent_at). Main was still at v23 when I started; another open project adds a
  migration, so the number is re-checked at merge.
- Decisions the issue left to me, named in the PR:
  - "Connected" = the tunnel session is up (and the registration is not deregistered).
  - A refused row (bad-row too-old / malformed / off-grid) gets sent_at = 0, so it is pruned
    at 25 h and never retried; NULL stays "unsent".
  - A 400 this Tower cannot read (no bad-row, index out of range, unknown reason) is treated like
    `malformed`: stop until restart, so no call is ever repeated unchanged.
  - Exclusion matches the address name or the directory name (more private, never less).
  - A listed workspace's unsent rows follow the literal retention rule (kept 30 days while on);
    taking a name off the list sends them, as turning reporting on sends the backlog. Documented.
  - A workspace with no sendable address name (ambiguous, >255 chars, control chars) is held and
    counted owed; the status says why.
  - A malformed setting keeps unsent rows (nothing owed is dropped) and sends nothing; the
    status shows the error naming the key.
  - Log lines: the home directory is rewritten to `~`; no row data ever enters a message.
- Ran only targeted test files locally; the full suite runs once, through porch's check.
