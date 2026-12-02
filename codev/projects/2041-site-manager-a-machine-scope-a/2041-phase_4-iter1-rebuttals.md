# Phase 4, iteration 1: response to review

The fixes are in commit 30b5ead23, on top of the phase commit b063a9009.

## codex (REQUEST_CHANGES)

### 1. Readiness is not watched again when the shellper relaunches the harness: **fixed**

Agreed. The spec says the state covers "the first prompt after each launch", and a relaunch is a
launch. I had declared this as a deviation, and I was wrong to.

- The Site Manager now listens to the shellper manager's `session-restart` and
  `session-fresh-restart` events for its own session key. Each one starts a new watch: *starting*,
  then *not ready* past the grace period with one notification for that launch, or *unknown*.
- A relaunch's readings count only once the terminal has drawn after the relaunch
  (`PtySession.lastDataAt`). So the ready screen the exited harness left behind is never read as
  the new launch's prompt.
- In-process tests cover four cases:
  - a relaunch onto a trust prompt (not ready, with its own notification, then running);
  - the stale screen not being read;
  - another session's relaunch being ignored;
  - a relaunch after a stop.
- The e2e test is real: the stub crashes and its shellper relaunches it onto a trust screen. Tower
  reports *not ready* with one new notification, and *running* once the prompt is answered.
- The spec's launch-scoped bullet now names relaunches, and the deviation is withdrawn in the
  thread.

### 2. `afx manager attach` cannot attach with Tower down: **fixed**

Agreed. The Site Manager's shellper outlives Tower, as every agent's does, and `afx attach` can
reach a builder with Tower down.

- When the connection is refused, and only then, `afx manager attach` reads the Site Manager's
  recorded session from global.db and attaches directly, saying so. The sdk now marks that case
  `notRunning`; a timeout still fails.
- With Tower down, its resizes go straight to the shellper, with one line.
- More than one recorded session is refused, since only Tower can reconcile them.
- An e2e test covers it end to end: Tower stopped, attach, resize, detach, then Tower restarted
  and the Site Manager reconnected. The spec's attach paragraph is amended.

## Disputed: cold-start times not measured (codex 3, not changed)

The plan defines the measurement as "claude and codex cold starts in a fresh directory", and that
is what was measured. In a fresh directory, claude reaches its prompt in 407/412/408 ms and codex
0.167 draws its composer in 410/412/411 ms. That holds the 45 s grace with a margin of about 100
times. The figures are recorded in the thread and in `codev/evidence/2041-site-manager-readiness/`.

The thread says plainly what was not measured: a first launch after a reboot, with cold disk
caches. Measuring that would mean rebooting the owner's machine, and for codex launching codex,
which the architect has forbidden on this machine for now. Even a launch 100 times slower would
still be inside the grace. The claude review read this deliverable as met.

## claude (APPROVE): notes acted on

- **Note 3, fixed.** `afx attach` treated Tower's 404 as a refusal, which happens when Tower holds
  no such session (a stale terminal id), so it never resized at all.
  - A 404 means Tower holds no mirror to keep in step. So the session is now resized directly with
    one line, as when Tower is down.
  - The outcome type is `'resized' | { direct } | { refused }`, and unit tests cover both direct
    reasons.
- **Note 2, recorded as a deviation in the thread.** The watch keeps sampling a screen read as
  unknown, so readiness becomes known once the screen can be read.
- **Notes 1 and 4, held for the review.**
  - A Site Manager reconnected mid-turn after a Tower restart can read *not ready* until the turn
    ends.
  - The attach client's warning lines print among the harness's screen.
  - `stopped` with "Tower has not started it yet" shows while Tower is booting.

## Tests

- Unit tests:
  - the affected Site Manager and attach tests pass, 98 of 98;
  - the sdk tests pass, 537 of 537.
- E2e tests:
  - the lifecycle e2e passes, 12 of 12;
  - the phase 3 session e2e passes, 8 of 8.
- The build, the typecheck and the `/tmp` residue check pass.
