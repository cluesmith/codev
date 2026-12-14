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

Review round 1: all three reviewers requested changes; most accepted (answers in the rebuttal file).
Kept against their advice, because the issue asks for both: the cross-Tower builder lookup, and the
GitLab and Gitea review scripts.

Owner approved `spec-approval` on 2026-12-14 (UTC), relayed by main, at head `81b120d0c`, including
open questions 1 to 4 as the spec decides them. A substantive spec change after that head needs the
approval renewed.

Main's notes for the plan: say which parts are extension work (the vscode seat reviews that half at
plan and PR). The revised spec had no second review round, so the plan review is its next outside look.

## Plan

Thirteen phases in three parts (runnable PRs; lenses and queue; delivery), one PR. Extension work is
phases 7, 8 and 12, plus part of 13.

Found while checking the code for the plan:

- `codev check`'s worktree checks refuse a detached HEAD and ignore root `.builder-*` files, so review
  worktrees need their own "what would be lost" check.
- `git rev-list HEAD --not --all` never sees a local commit on a detached HEAD, since `--all` includes
  that HEAD. `--not --glob=refs/*` does.
- GitLab publishes all of a user's draft notes together, so posting must stop if some already exist.

The plan adds four stricter rules where the spec is silent, listed there under "Rules this plan adds".

Plan review round 1: Claude approved; Gemini and Codex requested changes, all accepted (answers in the
rebuttal file). The main ones: clearing a dead queue lock could let two writers in; refs were written
before the database row; the posting route did not define `find`. Main's asks are in too: room for a
verdict and for thread replies in `pr-review`, `builder-diff-cache.ts` keeps its name (#2031), and the
reason for a preview panel of its own.

The owner asked whether PR comments share the builder's queue file. They do not, and phase 4's title now
says so.

Architect vscode reviewed the extension half at `bfa91d8e4`: four changes to the plan, none to the spec,
all confirmed in the code and added. No `REVIEW` marker may be written into a review worktree, and the
`Codev: Add Review Comment` command turned out to be a third writer besides the two named. The Codev
panel is hidden by passing `pr#<id>` as its existing pin, so `panel-provider.ts` does not change. The fork
rule is one shared function, and Tower applies it too. The preview panel's life is spelled out.

The owner asked for PR comments to work the same way as builder comments ("not the 'same' file, same
approach", relayed by main). The plan had a second set of lenses, comment controller and store. Phases 4, 8
and 12 now share the builder's, keyed by `pr#<id>`; the queue file stays beside the worktree (D10). The
spec needs no change: only the plan had asked for separate components. A regression test runs a builder
and a PR side by side.

Architect vscode accepted the shared components at `43537cdd5`, with two more changes, both added: the
queue store picks one of two backends per key, and the forward commands refuse a PR instead of only hiding
from its menus. While checking, found two more places that assumed a builder: the store's `loadState`, and
the comment controller registering a worktree.
