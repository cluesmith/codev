# bugfix-2309: a slow signed-out agy lets a whole burst of reviews start it at once

## Investigate

Reproduced with five separate `consult -m gemini` processes against a stand-in `agy` (never the
real one), before any change:

| Stand-in | Starts in a burst of 5 |
|---|---|
| sign-in banner at 3.4 s | 5 (one at once, four together at about 3.7 s) |
| sign-in banner at 2 s | 1 |
| signed in, review takes 8 s | 5 (same shape: one, then four together) |

Root cause: `runAgyOnce` (`consult/index.ts`) has a 3 s timer that calls `preflight.publish('auth')`
when agy has said nothing. That writes the guess into the shared cache as if it were a finding, and
every waiting caller polls that cache, so all of them go at once. The late banner does correct the
cache, 0.4 s too late for them.

Fix shape: do not record the guess. At 3 s the caller only lets go of the lock. The waiters, who
until now only polled the cache, also try for the lock, so the next one starts alone and the rest
wait on it. A sign-in banner or a finished review is recorded whenever it comes and settles it for
everyone still waiting.

Two things that shape needs:
- the wait limit (6 s) has to count per lock holder. Counted over the whole wait, the fourth and
  fifth caller run out of it and start together.
- a review that ends after the 3 s has to be recorded, which the once-only `publish` refused.

## Fix

As planned: nothing is recorded at 3 s, the lock is let go, and the waiters take it in turn. The
three new tests fail on the old code (5 starts where at most 2 are allowed) and pass on the new.

Five separate `consult` processes from the built CLI, same stand-in as above:

| Stand-in | Starts before | Starts after |
|---|---|---|
| banner at 3.4 s | 5 | 2 |
| banner at 2 s | 1 | 1 |
| banner at 7 s | not run | 3 |
| signed in, 20 s review | not run | 5, at 0.9, 4.0, 7.1, 10.0 and 13.2 s |

The last row is the price: signed in with no verdict recorded, each further caller starts about 3 s
after the one before it, until the first review ends. A recorded verdict lasts 30 minutes.

Side effect worth knowing: the cache now says "signed in" only after a review has finished. Tower's
quota reader and `codev doctor` read that file, and no longer see a guess in it.

## Checks

The first full-suite run failed on three tests in two files this branch does not touch
(`spec-1229-merge-task`, `record-reader` twice): two 5 s time limits on a busy machine, and a third
that follows from the second, whose body goes on writing the file the next test reads. PR #2297 has
found and fixed that one. On the architect's word I took its commit that allows longer limits for
one local run (`CODEV_TEST_LOADED_MACHINE=1`); the second run passed whole. CI keeps the short limits.

Fixed along the way: #1596, the re-probe test in `agy-auth-cache.test.ts`, which set a 50 ms limit
and then checked an answer that could already be older than that.

## Reviews (PR #2312)

Codex COMMENT, Claude APPROVE. Taken: the test file's header still promised "at most once", and a
spawn that throws kept the lock for a minute (there before this change; one line in the `finally`,
with a test). Not taken: a limit on the total wait, because the callers past it would start together
again, which is this bug; and a looser bound in the burst test, because the issue asks for at most 2.
Left alone: the lock is also kept if writing a long prompt's temp file fails, just before the run.

Merged main after PR #2308 landed: one conflict, two import lines in `consult/index.ts`, each side's
own line kept. Build and the 605 consult and doctor tests pass on the merge.

## Approved

The owner approved PR #2312 (relayed by the architect). Merged main once more first, for PR #2305
(consult's temp folder), which changes the same file: no conflict. Build and the 615 consult and
doctor tests pass on the result, and the burst of five separate processes still gives 2 starts with
the banner at 3.4 s. What is left is the architect's read of the merge, porch's final record and
the merge itself.
