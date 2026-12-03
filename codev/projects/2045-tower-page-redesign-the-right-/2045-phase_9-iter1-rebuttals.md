# Phase 9, iteration 1: responses

## Codex (REQUEST_CHANGES)

**The Windows workflow rerun was still in progress.** Agreed, and it was right to hold the phase
on it: that rerun failed. Three runs, in order:

1. 47042575671 (on 4798e9a9a): Unit tests failed in two files, both this project's tests.
   - `skill-refresh`: the afx skill's new version was missing from the shipped skill history.
     Regenerated (f3146b2a4); macOS's unit run caught it too.
   - `site-agents`, 10 of 15: the test's terminals fake keyed workspaces by raw path, and the read
     asks under `workspaceKey()`. Fixed in the fake (1f84a0aa0). Tower's own map canonicalizes on
     both `get` and `set`, so the product was right.
2. 47044722733 (on 1f84a0aa0): `site-agents` 4 of 15 still failing, for a second reason in the same
   fixture. Its temp folder kept the runner's 8.3 short name (`RUNNER~1`), so the builders rows it
   wrote carried worktree paths the read (which lists builders under the long name) did not match.
   The test now makes its folder with `normalizeWorkspacePath()`, Tower's own spelling and the
   repo's convention for Windows-run tests (47981d7ab). The product is unchanged: the read uses the
   same spellings as the existing overview (`normalizeWorkspacePath` for the builders query,
   `workspaceKey` for the listing).
3. 47046346597 (on 47981d7ab): green. Unit tests, CLI tests, install verification, and both probes
   (windows-latest, windows-11-arm).

## Claude (COMMENT)

1. **`testing-guide.md` taught the removed Launch form.** Fixed (0137cf116). Its example filled
   `#project-path` and clicked Launch on port 4100, and its run command named a script that does
   not exist. It now starts a stopped workspace from the Site view, on a throwaway Tower, and runs
   the real suite with `TOWER_TEST_PORT`.
2. **"it leaves Recent" in six docs.** Fixed (0137cf116), and in two more places the review did not
   list: `afx workspace remove`'s dry-run output (`workspace-remove.ts`, which the person reads) and
   the removal module's comment. The wording is now "is no longer listed", which is true of
   `afx workspace list` and the Site view alike. The shipped skill history was regenerated again.
3. **Peers on "Tower's home page".** Fixed in both `agent-farm.md` copies: the landing page, on its
   Machine tab.
4. **The Windows rerun's outcome was not recorded.** Recorded above and in the thread.
5. **Nit: exact stopped count on the real Tower.** Taken. The two real-path tests now find the
   stopped group by `/^Stopped workspaces · \d+$/` (as `spec-2041-parity` does) and check this
   suite's stopped workspace by name. Both were rerun and pass. The exact Decisions lists stay exact:
   only running workspaces contribute decisions, a workspace another suite leaves behind has no
   Decisions file, and the exact list is what the test exists to prove.
6. **Nit: R11's real-workbench check.** Agreed. It stays a hand check on the owner's Tower, done only
   with the architect's go-ahead, and the PR names it as open.

The e2e suite, the five Spec 2041 browser suites, and porch's build and unit checks are green on
this branch.
