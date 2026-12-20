# bugfix-2505 thread

## Investigate (2026-12-20)
- Root cause: `MailboxDrainer.recordStreak` (mailbox-delivery.ts) fires `onLiveness` at exactly
  `LIVENESS_STREAK_THRESHOLD = 10` unverified passes, and `noInputBoxPastThreshold` is the same count.
  The backstop tick and the fast `scheduleDrain` retries feed one counter, so ten checks can pass in
  ~14 s. Nothing measures time.
- One choke point: every route that tells the person reads the drainer's `unverifiedRuns`:
  `surfaceLiveness` (page notice, via `onLiveness`), and via `noInputBoxRunFor`/`noInputBoxFor`:
  the Stuck item (stuck.ts, Spec 2294) and its browser notification (Spec 2296), the owner/held
  notices and `afx inbox`/`afx status` (tower-routes `noInputBoxOf`), the Machine Manager words
  (mailbox-wiring ~911). There is no `isNoInputBox` symbol in the tree; `noInputBoxFor` is it.
- Reattach: an adopted session's copy is seeded from a 1 MiB cut of the replay. `screenRebuilt`
  only clears on a resize, which a pre-#2234 session never gets, so it cannot serve; a new
  `adoptedAt` on PtySession, compared with `lastDataAt`, says whether output arrived since.
- Plan: time on the clock as well as the count; adopted sessions do not count until fresh output or
  a grace period. Testing per architect: fake-clock unit tests + the replay-seed seam; no trial Tower.

## Fix (2026-12-20)
- `LIVENESS_MIN_MS = 150_000`: the mark is 10 passes AND 150 s since the run's first counted pass
  (both for the crossing and `noInputBoxPastThreshold`). Why 150 s: the false alarms were raised at
  ~14 s and delivered 18-75 s later, so each state lasted under ~90 s; 150 s clears that with margin
  and stays under the owner notice (180 s).
- `REATTACH_GRACE_MS = 150_000`: an adopted session (new `PtySession.adoptedAt`, stamped after the
  replay seed) is not counted until `lastDataAt > adoptedAt` or the grace has passed. Worst case for a
  truly stuck idle reattached dialog: ~5 min, later rather than never.
- Six new tests fail on the base code and pass with the fix. Three existing suites drove ten instant
  passes (stuck-judgment stage, #2214 live path, spec-2178); their clocks now move a ninth of the mark
  per pass. Surprise: the agent-state store keeps the real `Date.now` it was built with, so a report
  stamped on a spied clock reads as `future`.
- Full suite: remaining failures are not mine: `ide-server-windows`, `ide-version` (PATH has node in
  /usr/bin on this machine; fail on base too) and `conversation/stream.test.ts` (recorded on main, 5f782226b).
- Architect (b): reverted my own ide PATH fix (b32829fbc, same substance) and cherry-picked 459603ae5
  (Bugfix #2485: ide PATH tests + stream.test.ts large-window test) and b7c4bbb03 (Spec 2496: shellper
  spawn test), so the sibling PRs carry identical changes. stream.test.ts then passed 3/3 here.

## PR #2506 CMAP (2026-12-20)
- gemini APPROVE; claude COMMENT (no blockers). Real correction from claude: the copy is NOT seeded
  from `capRingSeed`'s 1 MiB cut. Every adopt passes `mirrorSeed: <whole replay>`; that cut is the
  ring's. The copy lacks an input box because the process's replay is itself only its most recent
  8 MiB (`REPLAY_PAYLOAD_MAX`; the log's 8388603 bytes). The seam test now uses production's call shape.
- Accepted trade, flagged in the PR: the no-profile alarm's recent-output check is now asked at the
  later crossing, so an unknown app that went quiet raises no loud alarm (still in `afx inbox`, and the
  owner notice is unchanged).
- Comment-only answers for the 3 x escalation vs 150 s ordering (only with escalationSeconds < 50) and
  for adoptedAt vs a lastDataAt from the process's clock.
- Architect relayed a Codex integration finding (REQUEST_CHANGES): output in the adopt's own millisecond
  was not seen as a draw (`lastDataAt > adoptedAt`). Now `PtySession.drawnSinceAdopt`, cleared at the
  adopt and set in `emitOutput`; new seam test for the same-millisecond draw fails with the old
  comparison and passes with the flag. CMAP re-run on the new head.
