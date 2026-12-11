# spir-2209: the Attention tab

## 2026-12-11 · specify: draft

Read today's Decisions tab end to end (file, parser, lint, splice, notice, both pages, VS Code, CLI).
What shaped the spec:

- There are **two** Decisions tabs: each workspace's dashboard and the Tower page. Both change.
- A question today goes in the ruling's slot, so it locks the item until the hub lifts it out by hand.
- The counts disagree: the Tower page counts items with no word yet; the dashboard and
  `afx machine decisions` count everything under `## Open`. The spec picks the first.
- Trap for whoever builds it: the page skips a document whose `version` (a hash of the file) is
  unchanged. Threads kept outside the file must feed into it, or answers never reach an open page.
- Main recommendation: threads in global.db, so a question and its inbox message are saved in one
  transaction and the hub's file keeps its writers.
- The Work tab already has a "Needs Attention" list; raised as a choice for the owner.
- #1970 (count in the overview and the Cockpit) is not built, so this absorbs it. #1891's rules and
  lint already are.

## 2026-12-11 · specify: review round 1 (the only one)

Codex and Claude both asked for changes; all text-level, nearly all taken. The ones that changed the
design: a question is quoted line by line in the message so it cannot forge the message's frame; the
hub's `QUESTION <id>:` notice keeps its form; the kind filter is cut (the groups do it); the claim
that builders cannot answer is narrowed, since Tower cannot verify who sent an answer.

## 2026-12-11 · spec approved; plan drafted

The owner approved the spec in the Decisions tab (main-228), with all five recommended choices. Six
steps; step 2 is the first that works end to end on a phone. Found while planning:

- The decisions document's `version` is also the paging key for another Tower's read, so that read
  keeps the plain parse; the threads are laid over only what the pages get.
- `afx workspace remove` must remove threads too, or a new workspace at the same path shows old ones.
- A test requires database step numbers to run without a gap, so ours is the next free on main.
- The Tower page refuses a whole list holding a problem code it does not know, so an unknown kind
  travels as `kind: 'unknown'`, not a new code.

## 2026-12-11 · plan: review round 1 (the only one)

Codex asked for changes, Claude commented; every point taken. Codex was right that removing threads
with their workspace contradicts the approved spec, so it left the steps and is a question for the
gate.

## 2026-12-11 · waiting at plan-approval (decision main-230); a test hazard

Until the fix for issue #2221 (a unit test that signals real processes) is on main and merged here:
`packages/codev/src/agent-farm/__tests__/tower-terminals.test.ts` sends a real SIGTERM to whichever
of process ids 1000-1007 exist. Never run that file by itself, and exclude it from any unit run I
start myself: `--exclude='**/tower-terminals.test.ts'`. Porch's own check is the exception. In CI, a
Unit Tests job that dies there with "Worker exited unexpectedly" and no failing test may be re-run
once, named in the PR. Not ours to fix in this PR.
