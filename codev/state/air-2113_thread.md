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

## Gate check: the architect's ruling on listed workspaces (2026-12-08)

- The architect checked the gate against the ten requirements and found them met. One of my open
  decisions was ruled the other way: a workspace on `tower.reportTimeExclude` must not build a
  30-day backlog that goes out when it is unlisted.
- Done in e33e45170:
  - While reporting is on, the record's flush prunes a listed workspace's unsent rows at 25 h,
    like every row while reporting is off.
  - `unsentKeeping` is shared matching with `owedRows` (address or directory name), and it looks up
    names lazily.
  - Those rows were already not owed.
  - Unlisting sends only what the record then holds, which is at most the last 25 h as of the last
    flush (every 6 minutes). This is the same rule as turning reporting on.
  - Docs and the `afx` skill are updated in both trees.
- Tests for both halves, each confirmed to fail with the prune disabled.
- Residual, kept per "other decisions stand": with a malformed setting the list cannot be read, so
  nothing is pruned early. A listed workspace's rows from a malformed period would be sent only
  if the fix also took its name off the list.
- No Windows run: the only change to `tower-server.ts` is the renamed function passed to the
  recorder.

## Forward-compatible answers, at the service's request (2026-12-08)

- The service will add bounds as new strings, with no status code changed. The architect agreed
  to two changes:
  - **A bad-row reason Tower does not know** used to stop sending until restart. It is now handled
    as `malformed`: that row is marked refused and the rest is sent. `future` and `too-old` keep
    their own handling. The first new one will be `too-many-workspaces`.
    - It is logged once a pass, by `reasonCode`: lowercase letters and hyphens, capped at 40,
      otherwise `unrecognized`. Never the raw text, and not called a defect in Tower.
    - A bad-row with no usable index is still DEFECT.
  - **Any 429** was already obeyed by its Retry-After whatever the body says. A long wait (hours
    or days, seconds or HTTP date) already works: passes check `notBefore` each block, with no long
    timer, and `nextTryAt` shows the date. A 429 `{error:'account-full'}` now sets the status to
    ACCOUNT_FULL.
- Mutation-checked: restoring the old known-reasons rule fails 2 tests, and dropping the
  account-full wording fails 1.
- Known limit: `notBefore` is held in memory, so a Tower restart during a days-long wait makes one
  early call. The service answers 429 again, and Tower obeys it again.
