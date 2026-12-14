# air-2282 thread

Issue #2282: the Machine Manager role says it is a manager, not an individual contributor, and
passes work in a workspace's subject to that workspace's main architect.

## Implement

- Read the whole role (`codev-skeleton/roles/machine-manager.md`; it is skeleton-only, no
  `codev/roles/` copy) before writing. New section "Workspace work goes to its architect", placed
  right after "What you do not do".
- Two existing lines would have contradicted it, so both changed:
  - "You do not do a workspace's work" was absolute, and the issue wants the person able to ask
    the manager to do a piece itself. It now says a workspace's work is its architect's, points
    at the new section, and keeps "you do not tell an architect what to build", qualified with
    "of your own accord".
  - "Ask the person first: send a workspace's architect anything that would change its work" now
    carries the clause the issue asked for: the person's own request, passed on in their words,
    is their word already.
- The Messages line said `<workspace>:architect` reaches "a workspace's architect". It reaches the
  one named `main`, else the first registered. Corrected so it agrees with "main architect" in the
  new section.
- Docs that describe the manager in their own words: both `agent-farm.md` copies (codev/ and
  skeleton) and `arch.md` ("It never does a workspace's work", which now conflicted with the
  person being able to ask). Nothing pins the role by hash or snapshot. The Tower e2e test reads
  the file live, and `packages/codev/skeleton` is a build copy that git ignores.
- How it reaches a running manager: Tower rewrites the role into the manager's home on every
  launch, but injects it only into a *fresh* conversation. A resumed one (a Tower restart, or a
  crash) keeps the role it started with. So after the install, the new text needs
  `afx manager restart --new-conversation` (or the person quitting the harness, which reruns it
  fresh). A `~/.codev/roles/machine-manager.md` override shadows the packaged role entirely.
- Not tried on the live Machine Manager, per the architect.
- Worktree had no node_modules; installed with `pnpm install --offline` from the local store
  (no download).

## PR

- PR #2284 opened, review in the body. Build and the unit suite passed at porch's checks; the new
  test passes (8 tests).
- CMAP: claude APPROVE, with two nits, both taken: a line past the file's wrap column (reflowed),
  and a sentence in the PR body on why Spec 2041's old "does not do a workspace's work" stays
  (a spec records what that project decided; arch.md is the living text). The first codex lane
  got "model at capacity" and gave no verdict. Its tree-changed warning was my own reflow,
  made while it ran. The retry, on the committed tree: codex APPROVE, no issues.
- Dashboard browser suite dispatched on the branch; it is linked in a PR comment.
- Stopping at the `pr` gate.

## Gate and merge

- Dashboard browser suite passed on fd590e1. The commits after it are porch's records only.
- The human approved the `pr` gate (relayed by the architect, 14 December); `porch approve` run.
- Merge: GitHub's review-required rule refuses porch's own merge, so, on the architect's
  instruction, `gh pr merge --merge --admin --match-head-commit` on the head porch names, once
  `codev check pr` reports CLEAR.
