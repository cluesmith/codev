# bugfix-2182 thread

Issue #2182: the stuck-delivery notice repeats for a message held `no-live-pty` to a builder
that is stopped on purpose, and its wording offers `afx interrupt`.

## Investigate (2026-12-10)

- Code reading: `MailboxDrainer.noticeOverdue` (`mailbox-delivery.ts`) arms an in-memory
  `notifiedAgents` guard per agent once a notice is enqueued, and clears it only when the
  agent's eligible held set empties. `stop()` clears it too. Notice threshold is
  3 x escalation age (default 180s), not 15 min.
- The notice body for `no-live-pty` falls through every branch of `formatOwnerNoticeBody` to the
  default: "delivery is STUCK… composer never classifies as a ready prompt… `afx interrupt`".
- Scratch Tower (port 4791, scratch `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR` and `HOME`,
  Machine Manager off, stub agent shell, escalation 5s): spawned a builder, closed its terminal
  (the dashboard's tab-close route), sent it one message → held `no-live-pty`. One notice at
  +16s with the wrong (interrupt) wording.
- Within one Tower lifetime the guard holds: ~120 ticks over 3 minutes, one notice.
- **Re-opener: a Tower restart.** `notifiedAgents` is memory-only; the drainer is started/stopped
  only at Tower boot/shutdown. After restarting the scratch Tower, a second notice landed 1.5s
  after the drainer started ("held ~197s"), superseding the first. A notice every ~15 min means
  the real Tower restarted that often (not read: the brief rules out the real Tower's files).
- Reported to the architect before coding.

## Fix plan

1. Durable once: `escalateHeldToOwner` treats a notice row about the agent created at/after the
   episode start (any status) as "already noticed" and returns true without enqueuing. No schema
   change. Limit: delivered notices are pruned after mailbox retention (30d).
2. Stopped vs should-be-running, from the same lookup that produced `no-live-pty`: no terminal
   listed for the builder in Tower's workspace registry = stopped ("held until resumed",
   `afx spawn <issue|id> --resume`, not "STUCK"); a listed terminal that is not live = the
   session ended without a stop (STUCK, names `--resume`). Neither names `afx interrupt`.
3. `afx inbox show` / the send response word `no-live-pty` as waiting for a resume.
- bugfix-2146 changes the same notice function (dialog branch); it does not touch the drainer.
- Architect confirmed from the real Tower's log: the reported "every 15 min" was two notices 16
  min apart, the second 1.7s after a Tower start (an install). Plan approved as written.

## Fix (2026-12-10)

- First version (did not ship): `hasRowWithKeySince` + `HeldOwnerNoticeInfo.stuckSince` (a notice
  created at/after the oldest held row's start = told). CMAP replaced it twice; what shipped is
  `noticedThisEpisode` (db/mailbox.ts): the newest notice is current only if the agent's eligible
  mail covered every moment since it (see the PR section below). `escalateHeldToOwner` returns
  true without enqueuing when it is. `noSessionFacts` + `noSessionNoticeBody` in mailbox-wiring; the formatter throws if
  a no-live-pty notice arrives without the facts (never guesses the wording).
- `NO_LIVE_PTY_WAIT` (sdk hold-verdict) shared by `afx send`'s held line and `afx inbox show`.
- air-1477 coalesce test now models a LATER episode (the same episode is never told twice).
- Regression test `bugfix-2182-stopped-builder-notice.test.ts`: real drainer + real binding,
  stop/start as the restart. Against the pre-fix source the headline case fails "got 2".
- Not done: `afx status`'s escalated hint still says "clear a stuck composer: afx interrupt"
  whatever the reasons; fixing it needs a per-reason field in the overview payload, and 2146
  rewrites status.ts. Named in the PR.
- E2E on the scratch Tower with the fixed build: two restarts, three episodes, each logged
  "already sent for this episode; not repeated", no new rows. Closed terminal → held-until-resumed
  notice; shellper ended without a stop → STUCK notice naming --resume. `afx send`/`afx inbox show`
  print the resume wording. Scratch Tower and its processes torn down (none left).
- Porch fix checks: build ✓ (35s), tests ✓ (582s).

## PR (2026-12-10)
- PR #2186 opened. CMAP iter 1: codex REQUEST_CHANGES (right: the guard compared the notice with
  the OLDEST held row, so a message arriving after the notice and outliving the first re-opened
  the episode at a restart). Reworked: `noticedThisEpisode` — the newest notice is current unless
  one of the agent's rows resolved after it with nothing else of its mail then held. New test
  fails "got 2" on the first version. claude APPROVE with notes; acted on two: the Machine
  Manager's per-sender notices (`escalateHeldToSenders`, Spec 2041) had the same repeat — same
  check per sender, notice scope given apart from the agent's; log levels now asserted.
- Side note: the architect found a stray node-pty spawn-helper (`sleep 300`) from my porch test
  run (issue 2174's leak); confirmed mine, one SIGTERM, none left. Check after terminal tests
  until PR 2175 is in this branch.
- CMAP iter 2: codex REQUEST_CHANGES (right again: a message held for release leaves the set
  without resolving, so a released one's new episode was suppressed). Now continuous coverage:
  a parked row covers nothing, a released one only from its release, so any error is one notice
  too many, never too few. Gaps are checked at the notice moment and at each covering row's end.
  claude APPROVE; fixed its vacuous spec-2041 "raised again" assertion (now ends the episode first
  and checks a real supersede). Noted, not changed: a replaced architect does not hear about an
  in-flight episode (the check precedes owner resolution); `afx status` hint follow-up to offer.
- CMAP iter 3: codex REQUEST_CHANGES (right: dismissing a parked row clears release_hold and
  records no release, so it read as held all along and could bridge two episodes). A finished
  remote row never released now covers nothing; released rows are never re-parked
  (remoteMailAllowed returns true for them), so every counted interval is within real eligibility.
- CMAP iter 4 (final head): codex APPROVE, claude APPROVE. Claude's comment-level notes applied:
  arch.md sentence on the no-live-pty branch + durable guard; machine-scope comment (episode is the
  Manager's; shared recipient key keeps the first counts); `inbox show` label `Waits:`; air-1477
  comment. Named in the PR, not changed: a reason that changes mid-episode keeps the first wording;
  a dead terminal in the shells map would read "afx spawn … --resume" (pre-existing "builder" text).
- Architect answers (09:19Z): (a) once per episode for every hold reason: wanted. (b) afx status
  per-reason wording: in this PR after PR 2184 lands, else filed. (c) agreed.
- Architect integration review (09:21Z): REQUEST_CHANGES, two points. (1) accepted limit, pinned by
  a test (dismissed remote row that carried the notice moment: one more notice after a restart).
  (2) fixed in b9e552552: the notice tells recipients apart from the registry (builder row or
  builder terminal / shell terminal / neither); a non-builder gets no resume command.
- 12:30Z: PR 2184 still open, so 2186 goes to the owner as it stands; the afx status hint is
  issue 2189 (filed by the architect). b9e552552 pushed on the architect's word.
