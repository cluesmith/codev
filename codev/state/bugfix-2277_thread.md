# bugfix-2277: tests that fail only in a full suite run on a busy machine

Scope from the architect: the tests listed on the issue, except `bugfix-1853-check-output` (its own
issue, #2288). In order of sightings, machine shells first. No longer time allowance as a fix unless
the time is shown to be needed. Loaded runs only on the architect's word, one at a time.

## Investigate

**1. Machine shells, two listed where one is expected.** Not a time limit and not a leftover of an
earlier case. In the CI log the extra shell is `Shell 2`, the one told to exit while Tower is stopped,
and Tower lists it as `running` from then on. A session process answers a new connection with
WELCOME, REPLAY and, when its program has already ended, EXIT, as three writes. When all three reach
Tower in one socket read, the client emits EXIT before `await client.connect()` has returned, so
before anything listens for it. EXIT is sent once, so the shell stays `running` for good. #2131 fixed
the same loss for DATA; EXIT was not covered. A fault in the product, for any session that ends while
Tower is down, not only in the test.

**2. Record reader, "following the tail" (an assertion).** Suspected: no race in the reader. The case
before it in the list, "reads the same entries both ways", passes its 5 s; vitest moves on but the
body keeps running, and it truncates and appends to `path`, a variable shared by the file, which by
then names the next test's record. To be shown by shortening the limit, without load.

**3. The cases that start child processes.** Suspected shared cause: the first run of a newly written
executable file on macOS, which #2207 measured at 0.3 to over 2 s. `createStubClaude` (claude-cli,
doctor, the claude lane, tripwire, the sign-in gate) writes a new one for every test and runs it
inside the test's limit.

### Shown

- **1** reproduced with real session processes and no load: a session whose program had ended while
  nothing was connected, reconnected 200 times; the exit was never heard in 102. The same four
  failures, with `Shell 2` listed as running, are in both CI runs that failed this way.
- **2** reproduced with no load, the file alone and the limit shortened from 5 s to between 0.6 and
  1.3 s: the long-line case times out and one *other* case, a different one each time, fails with
  `refused: stale`. No race in the reader.
- **3** measured: a newly written script takes about 200 ms to run the first time and 5 to 11 ms after;
  a symlink to a script that has already run, 9 to 20 ms its first time.
- **Attribution (Spec 823), in the browser suite:** the mocked `/api/state` calls `route.fetch()` on
  every poll of the page; one still on its way when the test ends fails it.

**Load used for the loaded runs:** 16 processes in a busy loop, and 4 loops that each write a new
script, run it, start `git` and start `node`, over and over, on an 18-core Mac. Started by one script,
which ends them all when the run ends.
