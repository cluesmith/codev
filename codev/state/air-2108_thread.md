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
