# Plan, iteration 1: answers to the reviews

Codex approved with no issues. Claude asked for changes; each point was checked against the code.

1. **The 5-second limit was not enforced inside the hold.** Right. `widen` has its own timing now (first
   output 1.5 s, 2 s in all), a first key needs at least 2.5 s left, and every wait inside the hold is
   bounded, with a test on how long the hold lasts. Racing the hold against a deadline was not taken: the
   losing side keeps running after the lock is gone and could still write, which is worse than a hold
   that is 50 ms late.
2. **A time-out after a Down stopped Tower answering everywhere.** Right, and the spec's rule was the
   cause. R8 now has a second exception: the time ran out with the dialog unchanged but for Tower's own
   moves. It stays the appearance's one attempt, since a retry loop is what the issue rules out. The risk
   is in the plan's table. The architect is told, because the rule was agreed with them.
3. **No accessor for where the terminal's log stood.** There is one: `PtySession.diskLogLength`
   (Issue #1897), the size read from the file itself. `logBytes`, which the review found, is another
   counter. The point about rotation stands, and the plan now says what the record says then.
4. **`screenPeers` would change the held-mail count with the setting absent.** Right. It is now exported
   unchanged, and the check names the Machine Manager itself through `resolveAgentForSession`.
5. **The e2e needs a shorter interval.** Taken: `CODEV_ACCOUNT_DIALOG_CHECK_MS`, as the husk sweep has.
   The file access, the sweep and the project's config are left to the unit tests.
6. **`claudeNamedStub` is fixed to one script.** Taken: it gets a parameter, and the plan says the gate
   knows the app by the command's name.

Smaller: one `peek()` for both readings (taken); the path of `liveness.ts` (fixed); moving `record.ts`
earlier (not taken: nothing reviews or ships a phase alone here, and the record's form follows from what an
answer does).
