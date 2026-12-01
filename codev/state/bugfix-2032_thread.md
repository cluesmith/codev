# bugfix-2032 thread

Issue #2032: tower-cron team update reports every review after a git checkout.

## Investigate (2026-12-01)

- Spawned with no git identity, so porch's first `status.yaml` commit failed and stayed staged.
  Architect set the identity; porch commits it on the next step.
- Worktree had no `node_modules`; ran `pnpm install --frozen-lockfile` to get vitest.
- Root cause confirmed in `packages/codev/src/agent-farm/commands/team-update.ts`, `collectEvents()`:
  - Step 4 (reviews) reports every `codev/reviews/*.md` whose filesystem mtime is under an hour old.
    A checkout / pull / rebase rewrites the files, so all of them qualify. The id is
    `file.split('-')[0]`, unvalidated and not deduplicated: `0039-*` stays padded, `bugfix-*` and
    `secfix-*` become `#bugfix` / `#secfix`, and ids with several files repeat
    (2, 39, 61, 81, 90, 612, 1819, 1967 have more than one file today).
  - Step 2 (gates) gates on `status.yaml` mtime too, and then looks for a line starting
    `approved: true`. Porch has not written that shape for a long time: gates are
    `gates.<name>.status: approved` with `approved_at`. So the step is both mtime-driven and
    blind to every real approval.
- Fix plan: reviews from `git log --diff-filter=A` (first-parent, so a merged PR counts at merge
  time); gates from the `approved_at` timestamps inside `status.yaml`. Strict numeric id parse,
  dedupe. One file plus its test; well inside BUGFIX scope.
