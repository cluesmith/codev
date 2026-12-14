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
