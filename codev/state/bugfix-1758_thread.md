# bugfix-1758 thread — a context-refresh boundary consumed by the next `porch next`

## 2026-12-14 — investigate

**Reproduced** with a scratch project in a vitest fixture
(`packages/codev/src/commands/porch/__tests__/bugfix-1758-refresh-owed.test.ts`). At the
advance from plan phase 1 to 2, porch serves the refresh task. Run `porch next` again without
refreshing, and the next build task comes back instead.

**Root cause: two halves.**

1. `next.ts` `refreshResponse()` records the boundary (`recordRefresh`) in the same write that
   emits the task, so "offered" and "done" are one fact. Spec 1470 chose this on purpose
   (Baked Decision 3, because of #1408). Transitions can loop, and the refresh ends in
   `/clear`, which cannot be undone. So "already refreshed here" had to be a fact recorded
   atomically with the transition. Recording it at the offer rather than at success was a
   separate choice: `afx self-refresh` may not write `status.yaml`, so there was "no
   completion signal", and a missed refresh was judged cheaper than a repeated one.
2. `acknowledged_at` is written by porch in `acknowledgeRefreshes()`, on next()'s normal
   path. The first `porch next` that gets past the transition branches stamps every
   unacknowledged record. It is inferred from "a builder asked for work". So the re-run that
   skipped the refresh also marked it acknowledged, and `porch status` showed a tick.

**Fix shape** (sent to the architect, who approved it with three additions): keep the
one-write guard against repeated clears and change only what counts as done.
- A new offer records `{boundary, offered_at}`.
- Done is `acknowledged_at`. Porch sets it only when it finds the receipt `afx self-refresh`
  leaves: its challenge, marked consumed before the clear, which is no longer deleted
  afterwards.
- Skipped is `skipped_at` plus `skip_reason`, set by the new `porch skip-refresh`.
- A boundary that is offered but neither done nor skipped is served again at the top of
  next().
- Records written by the present porch carry `at`, not `offered_at`. They are read under the
  contract they were written under: never served again, and shown as "offered, outcome not
  recorded".

**The architect's three additions:**
1. When self-refresh refuses because the harness has no in-session clear, its message names
   `porch skip-refresh` with a ready reason. The refresh task text says the same in one line.
2. The task text and the skill say what skip-refresh is for: a refresh that cannot be done,
   or one the architect told the builder to pass over. The reason is free text, it shows in
   `porch status`, and there is no limit on its use.
3. If the consumed challenge cannot be read, the boundary stays owed, and the served task
   says why and what to run. The PR says what a builder sees when it runs an older afx with
   a newer porch.

**Environment notes:** the worktree had no `node_modules`. I ran
`pnpm install --frozen-lockfile --offline` (local store only, no downloads), then built the
types, sdk and core packages so vitest can resolve them.

## 2026-12-14 — fix

**What changed** (commits `f8987ff46` Fix, `4294cf967` Test):
- `porch/context-refresh.ts`: records are `offered_at`, then `acknowledged_at` (done) or
  `skipped_at` plus `skip_reason`. `refreshOutcome()` reads done, skipped, owed or legacy.
  `checkRefreshReceipt()` reads the consumed challenge at the worktree root and says why
  whenever it cannot count it. The task text gives the re-serve explanation, the skip
  command with the project id, what skip is for, and the line for a harness with no
  in-session clear.
- `porch/next.ts`: the owed check runs right after the terminal check, before every
  transition. The inferred `acknowledgeRefreshes` is gone.
- `porch/index.ts`: new `porch skip-refresh [id] --reason`, with no human flag. Status shows
  ✓ done, ⊘ skipped (with the reason), … owed (! once stalled), or ? "outcome not
  recorded" for old records.
- `afx self-refresh`: the consumed challenge is kept as the receipt, so it is no longer
  deleted after the clear. A harness with no in-session clear (the new
  `HarnessCannotResetError`) gets a refusal naming `porch skip-refresh --reason "harness
  <name> has no in-session clear"` when there is a boundary.
- The skills (builder-refresh and porch, in both trees and for both providers) and
  `arch.md` are updated, and the shipped skill hashes regenerated.

**Decisions:**
- Clears stay at most one per boundary. The receipt is written BEFORE the clear, so an
  ambiguous `clear-failed` counts as done: that is the safe direction, with no second
  clear.
- A receipt is accepted only when it names the boundary and was consumed at or after
  `offered_at`. That stops a stale receipt from an earlier run with the same boundary id
  counting.
- A failed commit of the done record is not fatal. The receipt stays, so the next call
  records it, the same treatment the old ack write had.
- `skip-phase` is unchanged. It still prints its "refresh due" advice and records
  nothing, which is consistent under the new contract.

**Tests:** the regression file has 17 tests. Before the fix, the headline test failed on
its assertion. As a mutation check, disabling the owed check fails 9 of the 17 on their
assertions. The Spec 1470 tests were moved to the new contract. The integration test
copies the real orchestrator's consumed challenge into the worktree porch reads, so the
two sides are shown to agree.

**Merged origin/main** (`3fdcf12e6`, the phone keyboard) at the architect's word. It has
no files in common with this branch and merged cleanly.

## 2026-12-14 — pr

`porch done` for fix passed both checks on the merged head: build, and the full
`packages/codev` suite.

**The built CLI on a scratch project.** I pointed the Tower port at an unused port, so no
live Tower was involved. The advance offers `plan-phase:phase_2`, and the re-run serves it
again with "still owed: no refresh receipt". Status shows it owed. `porch skip-refresh
--reason "harness codex has no in-session clear"` records it, and next hands the build
task. With a receipt in place, `enter:review` goes straight to the review task and is not
served twice. Status ends with ⊘ for the skipped boundary (and its reason) and ✓ for
`enter:review`. `skip-refresh` with nothing owed refuses and writes nothing. Each record
is its own porch commit.

**apps/web after the merge.** Under this machine's Node 26, 255 tests in 22 files fail.
The common cause is that `localStorage` is undefined: Node 26's own Web Storage global
shadows jsdom's. With `NODE_OPTIONS=--no-experimental-webstorage` the whole apps/web suite passes (111 files; 1900 passed, 1 skipped).
CI runs Node 22. This branch changes nothing in apps/web.

**CMAP on PR #2267:** codex APPROVE (HIGH, no issues); claude APPROVE (HIGH, non-blocking
points only). From claude's list, three are fixed in `fb74c669f`:
- the stale skip-phase comment;
- the builder-refresh skill now names the architect's `afx refresh` case (no receipt, so
  skip-refresh rather than a second clear);
- receipt-message wording and quote style, plus a comment on the NaN guard.

One is declined: an aggregate skip count in `porch status`. Each skip already shows as its
own ⊘ line with its reason, and skips carry no limit by the architect's word.

Possible follow-up, not done here (it changes skip-phase's behaviour, not just a comment):
now that an offer means owed, skip-phase could record the offer for a boundary it crosses.
porch next would then serve that refresh, instead of skip-phase printing advice that porch
does not track.

## 2026-12-14 — merge

At 03:36 UTC the architect relayed the human's approval of the `pr` gate ("RULED main-265:
approve"), and I ran `porch approve bugfix-1758 pr --a-human-explicitly-approved-this`.
Earlier, when main moved to `4c784452a` (#2262), I did a trial merge: clean, with
`codev/resources/arch.md` the only file in common. My branch touches no apps/web file, so I
left the head as it was. GitHub's review-required rule refuses porch's own merge, so on the
architect's word I merge with `gh pr merge 2267 --merge --admin --match-head-commit <head>`,
on the head that porch's merge task names, once `codev check pr 2267` is CLEAR.
