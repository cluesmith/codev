# air-2108 — `afx tower connect --headless` (device sign-in)

## 2026-12-08 implement

- Built against the architect's brief on #2108 (H1–H5 and the headless connect contract, agreed with
  the service side). No contract field, path or answer changed.
- New `agent-farm/lib/device-sign-in.ts`: step 1 (start), step 3 (poll), the no-browser check,
  the name rules, `Retry-After` parsing. `tower-cloud.ts` picks the flow and owns the H4 fallback.
- The POST-with-manual-redirect that `redeemToken` used is now `postJson()` in `token-exchange.ts`,
  shared by redeem and both device endpoints.
- Two readings of the contract worth a reviewer's eye:
  - A poll answered `429`: the next poll waits `Retry-After` (or the interval when the header is
    missing), and the interval grows by 5 s as after `slow_down`, so a later poll is not early.
  - A poll that fails on the network is tried again at the next interval. That is how "an earlier
    `200` was lost" can be followed by `expired_token`, as the contract describes.
- H4 auto-chosen fallback races the browser callback against the paste prompt, shown at once.
  `prompt()` gained an abort signal and the callback server's wait gained one, so whichever loses
  is withdrawn (and the callback timer no longer outlives a successful callback).
- `tower-cloud-cli.test.ts` now pins a desktop environment in `beforeEach`: on a display-less Linux
  runner or over SSH, the auto choice would otherwise send those browser-flow tests to device
  sign-in. Test bodies unchanged.
- Checked the real path with the built `afx` against a local stub service: device sign-in end to end;
  auto-chosen + 404 → browser flow, paste prompt at once, registered with the pasted token (run under
  `script` for a pty: piped stdin feeds only the first readline interface, as it always has);
  `--headless` + 404 stops with the browser-flow advice.

## 2026-12-08 PR #2114, CMAP round 1 (codex REQUEST_CHANGES, claude COMMENT)

- My first read of the architect's brief stopped at 60 lines and missed its tail: "Ctrl-C at any
  point registers nothing", a Ctrl-C test, and the notes. Codex caught it. Everything else in the tail
  was already done (Windows run, skill and reference in both trees).
- Driving the real binary in a pty showed Ctrl-C at the 404 fallback's paste prompt did NOT stop the
  CLI: readline closes on Ctrl-C, the callback server kept the process alive for 2 minutes, and a
  callback arriving meanwhile would have registered. Fixed in the shared `prompt()`/`confirm()`:
  Ctrl-C at a prompt now re-raises SIGINT, so it ends the process as it does anywhere else (it used to
  exit 0 at e.g. the name prompt). Four readline test mocks gained `on`.
- Poll wait reworked per both reviews: after a 429 the next poll waits max(Retry-After, grown
  interval), and no wait runs past the code's lifetime. A 429 says when the next check is.
- Also: `--name` checked after trim; trailing slash stripped from the service URL (it made `//api/...`,
  which a proxy could 404 and we would misreport as "device sign-in not offered").
- Kept: an empty paste still cancels (the brief says the paste prompt is unchanged apart from timing).

## 2026-12-08 CMAP round 2 (claude APPROVE, codex REQUEST_CHANGES), Windows

- Codex: device endpoints re-POSTed through any redirect, so a redirect could carry the device code
  elsewhere. Fixed: they never follow one (a redirect is an unnamed answer, so the flow stops). Redeem is
  untouched, since the contract fixes it, and its manual follow was only an http→https safety net
  (`cbab99f7f`).
- Codex: an in-flight poll can run up to 30 s past `expiresIn`. Not changed: aborting at the deadline
  could throw away a token the service already issued (the contract's lost-answer case). Wording in the
  PR made precise.
- Claude: no test drove the real command tree. Added `air-2108-connect-options.test.ts`; swapping the
  `--headless`/`--no-headless` declarations fails it.
- Left for the architect: WSL without WSLg falls under the brief's "Linux with no display" rule though
  its browser flow works; the rule is kept as written.
- Windows on `17fbcc7`: all green except `peer-storage-migration` "counts a flood…", which timed out
  twice (31.6 s, 52.3 s; limit 30 s). Pre-existing: `main`'s own Windows run today took 28.2 s for it.
  It is 1,000 file-backed SQLite writes with synchronous=FULL, bound by runner disk. Named in the PR.

## 2026-12-08 architect gate check

- Accepted: the poll-abort rebuttal and the WSL rule as written. Asked: fix the flaky Windows test in
  this PR. `peer-storage-migration` "counts a flood…" now has 120 s on Windows (default on POSIX), its
  content unchanged, with a comment saying why (disk-bound commits; 19–52 s seen against 30 s).
- The service side is confirming the three contract readings (429 wait, retry after no answer, no
  redirects) through the architect.
