# spir-2325: runnable pull requests, and review feedback that reaches the author

## Specify

Read the PR view, review queue, dev/setup, cleanup, forge scripts and cross-Tower reads, then wrote
the spec. The issue has no Baked Decisions section, so its open questions are answered in the spec.

Main decisions:

- Review worktrees live in `.reviews/pr-<id>`, with their own table and `afx pr` commands. Anything
  under `.builders/` is listed as a builder by about twenty readers.
- A fork PR needs a typed confirmation, per commit, before any checkout exists.
- The queue sits beside the worktree, not inside it: a PR could commit its own queue file.
- One review on the PR, then an optional message that only links to it.

Found by testing git directly: with a relative `core.hooksPath` (husky style), a `git checkout`
inside a worktree runs the PR's own `post-checkout` hook. `git worktree add` from main does not,
since it resolves the path from main. So Codev's own checkouts must disable hooks. Also, checkout
silently overwrites ignored files unless given `--no-overwrite-ignore`.
