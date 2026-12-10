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

- `hasRowWithKeySince` (db/mailbox.ts); `HeldOwnerNoticeInfo.stuckSince` carried from the
  drainer; `escalateHeldToOwner` returns true without enqueuing when this episode already has a
  notice row. `noSessionFacts` + `noSessionNoticeBody` in mailbox-wiring; the formatter throws if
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
