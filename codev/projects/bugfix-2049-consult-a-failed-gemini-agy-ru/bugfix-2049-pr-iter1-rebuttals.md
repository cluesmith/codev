# bugfix-2049 — PR review, iteration 1: responses

## codex — REQUEST_CHANGES

**Commits `4acdc6458`, `2b8769e10`, `7dc278ea0` begin with `chore(porch):`, not `[Bugfix #2049]`.**
Disagree. Those are porch's own state commits (`porch init`, the phase transitions), written by
porch itself on every builder branch; 12 of the last 30 commits on `main` carry the same prefix.
The `[Bugfix #2049]` rule in the fix prompt governs the builder's fix and test commits, which all
carry it. Rewriting porch's commits would mean rewriting pushed history for no gain. No change.

codex found no code-level blockers.

## claude — COMMENT (all six notes taken)

1. `slow-exit` test spent 3s of vitest's 5s POSIX default → given a 15s timeout.
2. `validateGeminiTimeoutMinutes` had no test → `it.each([0, -1, '10', true])` asserts the lane
   fails at config load, naming the key and value, before agy is spawned.
3. Retry can double wall clock → consult.md now says the limit is per attempt and the retry gets its
   own. Capping the retry to the remaining budget would change the `--print-timeout` argv between
   attempts and the timeout wording; the retry is for runs that fail some other way, which in the
   records behind #2049 fail fast.
4. Quota matched against the capped tail only → now `raw` or the tail, as timeout markers are.
5. A successful retry no longer publishes `auth` (once-only latch) → comment in `runAgyOnce` says so.
6. consult.md table lacked the zero-exit / no-output row → added (it is retried once).
7. Informational; no action.
