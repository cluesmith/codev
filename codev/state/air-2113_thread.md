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

## PR phase (2026-12-07)

- porch's checks passed: build, and the full unit suite (run once).
- Playwright: one new test in `spec-2093-overview.test.ts`. On the usage Tower, `tower.reportTime: true` in
  its machine config makes the note say it reports, what is owed, and that it is not connected.
  The screenshot is of the Workspaces block only, with made-up figures routed in.
- PR #2115 opened, with the review in its body.
- CMAP: codex REQUEST_CHANGES, claude COMMENT. Fixed in a5208f23d:
  - Two paths that share an address name are one row on the wire. Before, a resend after one of
    them changed carried only the changed path, and the service would have overwritten the sum
    with a partial count. `readOwed` now returns every row of a block that has an unsent row, and
    `owedRows` sends the whole (block, name) sum when any part of it is unsent.
  - A Retry-After no Date can hold is unreadable (one block), so `status()` cannot throw.
  - The run of `future` refusals resets on a pass that stops for another reason.
  - `isSecureCloud`'s throw is caught; the timer's pass has a `.catch`.
  - Tests added: the call timeout, a mark that cannot be saved, a single-row 413.
- Not changed: the 255 limit is counted in UTF-16 units ("characters" in the contract; this
  errs strict).
- Every PR check passed on a5208f23d. The Windows run passed on that head (run 47989592822).
- Migration v24: main is still at v23 as of this writing. Re-check at merge.
