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
