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

## Fix (2026-12-01)

- Push briefly failed (git had no GitHub credential helper); the human ran `gh auth setup-git`.
- Fix and tests committed. Reviews: `git log --first-parent --diff-filter=A` on HEAD, strict
  `^0*(\d+)-…\.md` id, deduplicated. Gates: `gates.<name>.approved_at` from `status.yaml`.
  New tests fail on the old source (5 of them) and pass on the fix; on the real repo with every
  review mtime touched, review events went 288 → 0.
- Known limit, left as is: a review is dated by its commit (or merge) on the checked-out branch,
  so one merged on GitHub more than an hour before the local pull is not reported. The PR-merge
  step already covers that event from the forge.
- BLOCKED at `porch done`: the `tests` check fails on 12 tests in 3 files that have nothing to
  do with this change and fail the same way run alone on this machine:
  - `ide-version.test.ts` (2) and `ide-server-windows.test.ts` (1): expect the Node directory
    prepended to a PATH that starts `/usr/bin`; here Node itself is `/usr/bin/node`, so the
    dedupe leaves one entry where the tests expect two.
  - `check-worktree.test.ts` (9): expected scaffold list includes `.claude/settings.local.json`,
    which the report does not list on this machine.
  `session-manager.test.ts` "logs session exit without stderr tail" timed out once in the full
  run and passed alone.
