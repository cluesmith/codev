# #2473 — notification test drift and replay runtime

## Investigate

- Reproduced in the reported workflow logs: dashboard run 50355774801 had 24 passes and two failures in the notifications step; the first Stuck attempt had no mail, while a later mail example begins `STUCK`. The request was untracked and its answer remained untold. Windows run 50355780885 shows the made-up day exceeding the 30 s limit.
- Read #2448 and its gate ruling in #2454: a still-stuck terminal wakes from two minutes after comparison, a clearing rides, and answers to untracked requests ride. An answer to a tracked request still waiting on the owner wakes as `ANSWERED`. The production wake, teller and message code agree with that contract; the browser fixtures and expectations are stale.
- The replay clocks 17,280 ticks through the real teller on a file-backed SQLite database, though it uses one connection and tests no durability. The fake clock advances synchronously and the terminal stand-in has no real delivery delay. The hot path is SQLite work (queries every tick and transactions for changes and delivery). Baseline locally: ~1.26 s for the replay; the Windows timeout is specific to its runner. Keep the same ticks and assertions and measure the replay with an in-memory SQLite database.
- No Tower-side clock override exists in the notification harness. Keep the real duration and measure from the persisted comparison time using the suite's scratch database. Tests-only, within BUGFIX scope.

## Fix

- The browser Stuck flow observes the comparison timestamp, checks no early mail and the fixed STUCK item code, and files a decision to carry the clearing as ALSO. The answered-request flow tracks before answering and still exercises the same three browser notification paths using ANSWERED's item code. The stand-in clears its prompt after any delivery, including direct Track notices that can otherwise get ahead of a change message.
- Replay alone now uses in-memory SQLite; all 17,280 ticks, the schema, delivery and assertions are unchanged. Local replay dropped from about 1.26 s to 0.81 s. The whole touched unit file passed (51 tests); package build passed. A first local browser probe under Node 26 saw startup warnings printed into the Stuck stand-in's terminal and failed before the mail assertions. Retrying with the warnings off on fresh isolated Towers.
- Porch's fix check defaults to the full suite; requested confirmation from the architect to scope the existing check command to the touched unit file as instructed.

## Verified before PR

- The tracked-request Chromium scenario passed all three notification paths. In the Stuck scenario, the page showed the clearing before the comparator persisted it: Stuck changes are only compared every third tick (15 s). With a polling budget covering that cadence, the isolated Chromium test passed: first STUCK mail at 120.0 s from comparison, both press paths, and a later WAITING message carrying the clearing as ALSO.
- The architect kept the required check unchanged and asked that it run once when the machine was quiet. Porch passed both package build and the full unit suite and advanced to PR.

## PR review

- Opened #2474. The configured lanes found no required code changes: Codex requested evidence from the final-head browser and Windows workflows; Claude commented with the same verification condition, plus non-blocking polling and documentation notes. The local pass is not Windows proof. Dispatch both on the PR gate head and leave approval pending until the relevant checks are green.
- The no-mail check immediately after Tower records the clearing only excludes an already-written notice. The browser's positive check is that the clearing arrives as ALSO with a WAITING decision; the unit suite separately covers riding changes in isolation.

## Final verification and approval

- Dashboard E2E run 50393653939 and Windows full suites run 50393658361 passed on gate head 60128db01. The PR links both runs. The architect relayed explicit human approval on December 19; merge remains subject to Porch naming the final head and the PR check clearing it.
