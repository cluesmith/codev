# Plan: Runnable pull requests, and review feedback that reaches the author

**Specification**: [codev/specs/2325-runnable-pull-requests-a-local.md](../specs/2325-runnable-pull-requests-a-local.md), approved 2026-12-14 at head `81b120d0c`. `D1` to `D13` below are its decisions.

## Executive Summary

The spec's Approach 1: a review worktree is its own kind, with its own folder, table and commands. It
shares the setup, dev and safe-removal code that builders use. Reviewing one uses the same lenses, comment
box, queue store, lists and commands as reviewing a builder; only where the comments go differs.

Thirteen phases, each one commit, all in one PR. They fall into the spec's three parts, and each part
works without the next.

| Part | Phases | Works at the end |
|---|---|---|
| A. Runnable PRs | 1 to 7 | Check out, run, refresh and remove a PR, from the CLI and then from its row |
| B. Lenses and queue | 8 | Comment on the real files; comments survive a reload and a refresh |
| C. Delivery | 9 to 12 | One review on the PR, then an optional message to the owning builder |
| Docs and whole-feature checks | 13 | Adopter docs, native Windows run, rendered check |

**The extension half, for the vscode seat:** phases 7, 8 and 12, plus the extension sections of 13.
Phases 4 and 6 define the shared code and the served data that half uses. Every other phase is CLI,
Tower or forge scripts.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "state_and_paths", "title": "Review worktree path rule, state, and PR origin"},
    {"id": "checkout", "title": "Check out a PR: fork confirmation, guarded setup, afx pr checkout and list"},
    {"id": "dev", "title": "Run a PR's dev server: afx dev --pr"},
    {"id": "queue_core", "title": "PR comment queue file and line mapping"},
    {"id": "refresh_remove", "title": "Refresh and remove: afx pr refresh and remove"},
    {"id": "served_state", "title": "Served review worktrees, PR state, and workspace remove and export"},
    {"id": "ext_rows", "title": "Extension: row actions, merged rows and review worktree windows"},
    {"id": "ext_comments", "title": "Extension: worktree diffs, comment lenses and the PR queue"},
    {"id": "forge_review", "title": "Forge concept pr-review for GitHub, GitLab and Gitea"},
    {"id": "review_routes", "title": "Tower routes: review context and posting"},
    {"id": "owner_lookup", "title": "Find the builder that owns a PR"},
    {"id": "ext_submit", "title": "Extension: Submit Review preview, posting and the message"},
    {"id": "docs_and_checks", "title": "Adopter docs, rendered check and native Windows run"}
  ]
}
```

## What the code says

Read or run for this plan. These facts decided the design.

| Fact | Consequence |
|---|---|
| `assessWorktreeLocal` (`commands/check/worktree.ts`) throws on a detached HEAD | Refresh and remove need their own check, built from the parts it uses: `parseStatus`, `linkAt`, `isSpawnMade`, `listKeepCandidates` |
| `isBuilderScaffold` ignores any root `.builder-*` file and `opencode.json` | In a review worktree those could be the reviewer's files, so they count as changes |
| `git rev-list HEAD --not --all` gives 0 for a local commit on a detached HEAD: `--all` includes that HEAD. `--not --glob=refs/*` gives 1 | Remove uses the second form |
| `git worktree add` refuses a path git still lists but whose folder is gone. `git worktree remove --force` clears that one entry and exits 0 | Recreating a `missing` worktree clears its own entry first. No `git worktree prune`, which would touch others |
| Pointing `core.hooksPath` at an empty directory stops the PR's `post-checkout` in both `worktree add` and `checkout` | Codev uses an empty directory of its own. This needs no `/dev/null`, which was only tried on macOS |
| `symlinkConfigFiles` and `syncLocalConfigSnapshot` create parents with `mkdirSync` and follow a linked parent | They take an optional guard. Builders pass none and behave as today |
| `afx dev` finds the running server by its `Dev: ` label. `GET /api/terminals` has no folder, but `PtySession.cwd` exists | The list adds `cwd` |
| Dev terminals are never put in Tower's agent maps (`handleTerminalCreate`) | `pr#<id>` cannot enter a roster that way |
| `OverviewCache.resolvePrStates` uses the lists, then its cache, then one `pr-view`. An open PR outside the list is held for an hour | Review worktrees join that call. No new reader |
| `refs/codev/pr/<id>/` is pruned when a PR leaves the open list | Codev's own `refs/codev/review/<id>/` refs back merged rows |
| `afx workspace remove` calls every worktree inside the workspace a builder's, and counts detached commits on no remote as unsaved | It needs its own words for review worktrees, and must not count the PR's own head |
| `parseJsonBody` stops at 1 MB by default | The review route sets its own limit |
| `jq` is already used by GitHub, GitLab and Gitea scripts | The new scripts may use it |
| `gh api --input -`, `glab api --input -` and `tea api -d @-` read a JSON body from stdin (`tea` 0.14.1, `glab` 1.102.0) | No argument-length limits, and no path for Git Bash to convert |

### Rules this plan adds

The spec leaves these open. Each is the stricter reading.

1. **A `.codev/config.local.json` that the PR tracks is not overwritten.** The copy is skipped with a
   warning. Otherwise Codev's own copy would look like a reviewer's change and block every refresh.
2. **GitLab posting stops if the reviewer already has unpublished draft notes on the merge request.**
   GitLab publishes all of a user's drafts together, so those would go out without being in the
   preview.
3. **Refreshing a merged PR keeps the stored base ref.** After a merge the base contains the head, so
   a new base would make the diff empty.
4. **Setup and dev refuse when `origin` is not `same` and `fork_confirmed_sha` is not `head_sha`.**
   This is a second lock behind the checkout confirmation.

The spec counts the `forge` skill among the docs adopters get, but today it has only two copies and is
missing from `codev-skeleton/`. Phase 13 adds the two missing ones. That settles the `forge` part of open
issue #1318, so main should know; the rest of that issue is untouched.

### Names this plan leaves alone

`apps/vscode/src/views/builder-diff-cache.ts` and the settings it shares with the Pull Requests view keep
their names. Issue #2031 renames them after this merges.

Files that `pir-1131` is also editing, and exactly what this plan touches in them:

| File | Touched |
|---|---|
| `markdown-preview/preview-provider.ts` | One check in the message handler, before its three comment branches (phase 8). Nothing in lines 282 to 342 |
| `comments/plan-review.ts` | One condition in `isEligibleDocument` (phase 8) |
| `contextual-panel/panel-provider.ts` | Phase 7: nothing, the window passes a different pin from `extension.ts`. Phase 8: `post()` passes on a queue's read error. Nothing in the Document Review body |
| `contextual-panel/code-review.ts`, `webview/main.ts` | The read error, and the empty Code Review list's sentence (phase 8) |
| `review-queue/queue.ts` | Comment types and helpers are re-exported from the sdk (phase 4). `wrapBracketedPaste`, which `pir-1131` imports, and `buildSubmitMessage` stay where they are |
| `contextual-panel/document-review.ts` and the rest of the preview | Nothing |

## Test ground rules

- **Never the live Tower.** Tests that need a Tower start one with `startTower`
  (`__tests__/helpers/tower-test-utils.ts`): own port, database, agent-farm directory and home. The
  built `afx` binary connects to port 4100, so CLI commands run in-process, as `two-towers.ts` does.
- **Never a real forge.** A test workspace's `.codev/config.json` overrides `pr-view`, `pr-list` and
  `pr-review` with scripts that print a fixture. Script tests put a fake `gh`, `glab` or `tea` on `PATH`,
  as `bugfix-1137-gitea-tea-api.test.ts` does.
- **Real git.** A bare upstream whose PR head is on a hidden ref and which serves commits by SHA, as in
  `apps/vscode/src/__tests__/pr-git-fixture.ts`. Phase 2 writes the CLI's version,
  `__tests__/helpers/review-pr-fixture.ts`, with a second push, a hostile tree and a fork flag.

Paths: `AF/` is `packages/codev/src/agent-farm/`. Every phase also needs a green build, type check and
unit suite, so that is not repeated below.

## Phase Breakdown

### Phase 1: Review worktree path rule, state, and PR origin

**Dependencies**: None

#### Objective

The facts checkout stands on: recognise a review worktree path everywhere, record one, and know whether a
PR comes from a fork.

#### Files to Create / Modify

- Modify `packages/codev/src/lib/forge-contracts.ts`, `packages/types/src/api.ts` (`PRView`),
  `packages/codev/scripts/forge/{github,gitlab,gitea}/pr-view.sh`; create
  `packages/codev/src/__tests__/spec-2325-pr-view-origin.test.ts`; extend
  `spec-1951-forge-read-concepts.test.ts`
- Create `packages/sdk/src/review-worktree.ts` and `packages/sdk/src/__tests__/review-worktree.test.ts`;
  modify `packages/sdk/package.json` (export `./review-worktree`)
- Modify `AF/db/schema.ts`, `AF/db/migrations.ts` (v33); create `AF/db/review-worktrees.ts`
- Modify the callers of the builder path rule that decide what a workspace is:
  `AF/servers/tower-instances.ts` (registration, two lists, activation), `AF/servers/workspace-removal.ts`,
  `AF/commands/workspace-remove.ts` (target refusal), `AF/lib/workspace-import/validate.ts`,
  `AF/commands/send.ts` (`detectWorkspaceRoot`)
- Modify `packages/codev/src/lib/gitignore.ts`, `.gitignore`, `.vscode/settings.json`,
  `packages/codev/vitest.config.ts`
- Create `AF/lib/review-exclude.ts`
- Tests: create `AF/__tests__/spec-2325-migration-v33.test.ts`, `spec-2325-review-state.test.ts`,
  `spec-2325-review-paths.test.ts`; modify the tests that pin the newest version
  (`spec-2269-migration-v32`, `issue-2126-migration-v25`, `send-architect-identity`)

#### Deliverables

- [ ] `parseReviewWorktreePath(p)` returns `{ workspaceRoot, prId, worktreePath }` for a path at or
      inside `.reviews/pr-<digits>`, on either separator. The last match wins. A separator or the end
      must follow the digits, so `.reviews/pr-42.comments.json` does not match.
- [ ] `mayRunPullRequestCode(row)`, in the same file: true when `origin` is `same`, or
      `forkConfirmedSha` equals `headSha`. Pure, over the served row's fields. It is rule 4, written and
      tested once. Setup and dev in the CLI, dev in the extension, and Tower all call it.
- [ ] `isManagedWorktreePath(p)`: a builder's or a review worktree. The workspace lists, registration,
      import and removal use it. Activation refuses a review worktree and names the parent workspace.
- [ ] `afx send` from a review worktree resolves the parent workspace, as from a builder worktree.
- [ ] Migration v33 adds `review_worktrees` and `review_operations` with D2's columns, in one
      transaction. Column checks cover `origin`, `setup_state` and `op`. Fresh installs get the same text
      through `GLOBAL_SCHEMA`.
- [ ] `db/review-worktrees.ts`: read, write and delete rows, and take or release a claim. A claim is one
      `INSERT`. It is taken over only when its process is gone, or that pid's process started more than
      `PID_REUSE_TOLERANCE_MS` after the claim (`processes().startTime`, from the platform layer), by an
      `UPDATE` that names the old pid and time. So one of two takers wins. D2's columns are enough.
- [ ] `ensureReviewsExcluded(workspaceRoot)` adds a `.reviews/` line to `info/exclude` when no such line
      exists, whatever else the file holds. It finds the file with `git rev-parse --git-common-dir`,
      since a workspace can itself be a linked worktree.
- [ ] `.reviews/` in the `.gitignore` that `codev init` writes (`FULL_GITIGNORE_CONTENT` only).
      `CODEV_GITIGNORE_ENTRIES`, which `adopt` and `update` add to existing projects, does not change.
      Also in this repository's own ignore and test exclusions.
- [ ] `pr-view` reports `isCrossRepository` and `headRepository`. GitHub: `isCrossRepository` and
      `headRepository.nameWithOwner`. GitLab and Gitea compare source and target; a deleted source is a
      fork with no name. A preset that cannot tell omits the fields.

#### Acceptance Criteria

- [ ] No Tower route or command can make a review worktree a workspace.
- [ ] A v32 database migrates without touching any other table, and matches a fresh install.

#### Test Plan

- **Unit**: the path rule (POSIX and backslash paths with a drive letter, nesting, the queue file);
  `mayRunPullRequestCode` for each origin, confirmed, not confirmed, and confirmed at another commit;
  migration and state on
  a temporary database; two claims at once, a dead pid, a reused pid; the exclude line with the file
  absent, empty, without a final newline, already holding the existing Codev block, and in a workspace
  whose `.git` is a file; `init` writes the ignore entry while `adopt` and `update` add none; `pr-view`
  with fake CLIs for a same-repository PR, a fork, a deleted source and a forge that does not say.

### Phase 2: Check out a PR

**Dependencies**: Phase 1

#### Objective

`afx pr checkout <id>` makes a runnable, detached checkout, and no fork's code arrives unconfirmed.

#### Files to Create / Modify

- Create `AF/lib/review-pr.ts` (read and check one PR), `AF/lib/review-git.ts` (git with hooks off),
  `AF/lib/review-setup.ts` (write guard, setup), `AF/lib/review-prompts.ts` (fork question, terminal
  check)
- Modify `AF/commands/spawn-worktree.ts` (list setup entries once; optional guard),
  `AF/commands/setup.ts`, `AF/cli.ts`
- Create `AF/commands/pr.ts` (checkout, list), `AF/__tests__/helpers/review-pr-fixture.ts`
- Tests: create `AF/__tests__/spec-2325-checkout.test.ts`, `spec-2325-setup-guard.test.ts`,
  `spec-2325-fork-prompt.test.ts`; extend `setup.test.ts`

#### Deliverables

- [ ] The PR id must be a positive whole number. The base branch must pass
      `git check-ref-format --branch` and not start with `-`. Titles, authors and repository names are
      printed through `printable`, so a PR cannot put control characters in the terminal.
- [ ] One function lists what setup links or copies. Both the fork question and setup use it, so the
      question cannot leave out a file.
- [ ] The fork question exactly as in D3. Without a terminal it refuses with exit 1.
      `--a-human-allows-fork-code <full SHA>` must equal the head.
- [ ] Order: read the PR, refuse a stray folder or queue file, ask, take the claim, read the PR and row
      and look for strays again and stop if anything changed, add the exclude line, fetch both commits
      without writing a ref, write the row, write Codev's two refs, `git worktree add --detach`, set up,
      release the claim. A failure before the folder exists removes the refs and the row again.
- [ ] A PR already checked out: says so, names `afx pr refresh`, and exits 0. It runs setup only if setup
      has not completed. It never moves the worktree.
- [ ] `reviewGit` runs every command that creates or moves a review worktree with `core.hooksPath` set to
      an empty private directory and `submodule.recurse=false`.
- [ ] The write guard, checked before each link, copy and `mkdir`: the deepest existing parent's real
      path is inside the worktree, and the target is not a link other than Codev's own. Rule 1 above
      applies to the copy. A skipped entry is a warning.
- [ ] `afx setup --pr <id>` takes the claim and records `running`, then `done` or `failed`.
- [ ] `afx pr list [--json]`. Dev shows as `unknown` while Tower is stopped. The PR state comes from
      Tower's overview when it runs, and is `unknown` otherwise: `list` makes no forge call itself.
      (Phase 6 serves the state; until then it is `unknown`.)
- [ ] All `--pr` and `afx pr` commands refuse inside a builder or review worktree and name the root. Exit
      codes as in D7.

**What survives a crash.** The row is written before the refs and the folder, so neither is ever
unrecorded. Until then a crash leaves only the claim and commits git will collect. A claim with no live
process marks the row `incomplete`. Running `checkout` again resumes. It deletes a half-made folder only when the dead claim was a `checkout` and git does not list the folder, or still
holds its own `initializing` lock. Otherwise it keeps the folder and runs setup. A `missing` folder is
recreated at the recorded commit, after clearing git's entry for that one path.

#### Acceptance Criteria

- [ ] D3's and D4's rules hold for a same-repository PR, a fork, an unknown origin, a merged PR, a forge
      with no head SHA, and a shallow clone.
- [ ] `afx setup <builder>` and `afx spawn` behave as before: their existing tests pass unchanged.

#### Test Plan

- **Unit**: the question's text and each answer; branch names such as `main`, `a/b` and `-x`.
- **Integration**, real git: a `postSpawn` that fails leaves `failed`, and `afx setup --pr` then ends at
  `done`; a stray folder that appears while the question is open; a second checkout of a healthy PR;
  detached at the head; no local branch; `git push` fails; no agent is
  started; links, copy and `postSpawn` applied; a `post-checkout` hook in the PR under a relative
  `core.hooksPath` never runs; links committed at `.env`, at `.codev/config.local.json` and at either
  parent cause no outside write; a fork that is cancelled, has no terminal, or has the wrong SHA leaves
  no folder, ref or row; two checkouts at once; killed between each pair of steps, then resumed; a stray
  folder and a stray queue file refused and left alone; `git status` in main stays clean.

### Phase 3: Run a PR's dev server

**Dependencies**: Phase 2

#### Objective

`afx dev --pr <id>` serves the PR at main's ports, in the existing single slot.

#### Files to Create / Modify

- Modify `AF/commands/dev.ts`, `AF/cli.ts`, `AF/servers/tower-routes.ts` (`handleTerminalList`),
  `packages/codev/src/terminal/pty-session.ts` (optional `cwd` on the info type),
  `packages/sdk/src/tower-client.ts` (`TowerTerminal.cwd`), `AF/lib/worktree-users.ts`
  (`LiveTerminal.cwd`)
- Create `AF/lib/dev-terminal.ts` (find and stop the running dev, moved from `dev.ts`)
- Tests: extend `AF/__tests__/dev.test.ts`; create `AF/__tests__/spec-2325-dev.e2e.test.ts`

#### Deliverables

- [ ] Target `pr#<id>`, label `Dev: pr#<id>`, folder from the row. `--pr` with a builder id is an error.
- [ ] Each item of `GET /api/terminals` has `cwd`. A running `pr#<id>` in another folder is a different
      target and gets the swap question. With no `cwd`, it is taken to be this workspace's.
- [ ] `devCommand` is read from the workspace, never from the PR's tree.
- [ ] The CLI checks `mayRunPullRequestCode` before it starts dev.
- [ ] **Tower checks it too.** `POST /api/terminals` with `type: 'dev'` and a folder inside a review worktree,
      or a `pr#<id>` role, is refused with 403 unless the row exists and the rule holds. This is cheap: one
      row read, and only for such requests. It goes by folder as well as by name, so leaving out the label
      does not avoid it. It makes the rule hold for every caller that starts dev. It is not a sandbox: a
      caller with the local key can still start any command as an ordinary terminal.
- [ ] Callers check first, because the sdk's `createTerminal` returns only null on a refusal and would lose
      the reason.

#### Acceptance Criteria

- [ ] Swapping among main, a builder and a PR asks first, and `afx dev --stop` stops a PR's server.

#### Test Plan

- **Unit**: each swap pair; the same PR number in two workspaces; a list without `cwd`; Tower refuses dev
  for an unconfirmed fork by folder and by role, and allows a builder's, main's and a confirmed fork's.
- **End to end**, test Tower: a PR that changes a small server's reply. `afx dev --pr` serves the PR's
  reply at the same port that main's dev used.

### Phase 4: PR comment queue file and line mapping

**Dependencies**: None (used by phases 5, 8 and 12)

#### Objective

One implementation of the PR queue file and of "where is this line now", used by the CLI and the
extension. This is a new file, `.reviews/pr-<id>.comments.json`. The builder queue keeps its own file,
`.codev/pending-comments.json`. The comment itself is one shape for both: `PendingComment`, `LineRange` and
the add, edit and remove helpers move from the extension's `queue.ts` to the sdk, and `queue.ts` re-exports
them. `wrapBracketedPaste` and `buildSubmitMessage` stay in `queue.ts`. A PR comment adds `commit` and
`outdated`.

#### Files to Create / Modify

- Create `packages/sdk/src/pr-review-queue.ts` (schema, checks, changes; pure),
  `packages/sdk/src/line-map.ts` (hunks and mapping; pure),
  `packages/sdk/src/node/pr-review-queue-file.ts` (path, lock, read, replace, key)
- Modify `packages/sdk/package.json` (three exports), `apps/vscode/src/review-queue/queue.ts` (re-exports; its
  tests pass unedited)
- Tests: create `packages/sdk/src/__tests__/pr-review-queue.test.ts`, `line-map.test.ts`,
  `pr-review-queue-file.test.ts`

It lives in the sdk because the extension and the CLI both already use it. File access stays in its
`/node` part, which `import-boundary.test.ts` enforces.

#### Deliverables

- [ ] D10's schema. A file that cannot be parsed, or has another version, is an error that names the
      path. It is never read as empty and never overwritten.
- [ ] Every change: take `pr-<id>.comments.json.lock` with an exclusive create holding pid, time and a
      random token, read again, apply, write a temporary file beside it, rename. It fails after 5 seconds.
      Release removes the lock only while it still holds the writer's own token.
- [ ] A dead lock is cleared, never taken. The clearer first creates `….lock.reap` exclusively, reads the
      lock again, removes it only if its token is still the dead one, and removes `.reap`. It then
      competes for the lock like any other writer. So the lock is never absent while its owner lives, and
      one writer wins. A `.reap` left by a crash makes writers fail after 5 seconds, naming that file.
- [ ] On Windows the final rename retries while another process has the file open.
- [ ] Comments named by an unsettled `submission` cannot be edited or deleted.
- [ ] `submissionKey(ids)`: SHA-256 of the sorted ids.
- [ ] `mapLines(hunks, range, direction)`: the new range, or `changed`. `parseZeroContextDiff` reads
      `git diff -U0` output with renames.
- [ ] `remapComments`: each comment is mapped from its **own** recorded commit, so running it twice
      changes nothing and a missed run is repaired by the next. Nothing is dropped.

#### Acceptance Criteria

- [ ] Two processes adding comments at once keep every comment.

#### Test Plan

- **Unit**: lines shifted, changed, at either edge of a hunk, in a renamed file, in a deleted file;
  bad and future-version files; locked comments.
- **Integration**: several real child processes writing one file; a lock held by a dead pid, and by a live
  one past 5 seconds. Three writers stepped through the order the reviewers found: A sees a dead lock, B
  clears it and takes a new one, A goes on, C arrives. Only B may hold it.

### Phase 5: Refresh and remove

**Dependencies**: Phases 2, 3, 4

#### Objective

A review worktree follows its PR and can be removed, and the reviewer's work is never lost silently.

#### Files to Create / Modify

- Create `AF/lib/review-loss.ts` (what would be lost)
- Modify `AF/commands/pr.ts` (refresh, remove), `AF/lib/review-git.ts`, `AF/lib/cleanup-verdict.ts` (let
  `readWorktreeUsers` take a target that is not a builder's), `AF/cli.ts`
- Tests: create `AF/__tests__/spec-2325-loss.test.ts`, `spec-2325-refresh.test.ts`,
  `spec-2325-remove.test.ts`, `spec-2325-remove.windows.test.ts`

#### Deliverables

- [ ] `review-loss.ts` lists: changed, staged and untracked files (`status --ignore-submodules=none`, so
      a PR's `.gitmodules` cannot hide any); keep-list files; Codev's copies that differ from their
      source; commits no other ref holds (`--not --glob=refs/*`); work inside an initialised submodule;
      unposted comments, even with the folder gone. Codev's own links and matching copies are not
      listed. Root `.builder-*` files are. A check that cannot run is an entry, never a pass.
- [ ] **Refresh**, as D5. Local commits are those reachable from HEAD but not from the old head, the new
      head or Codev's head ref, so a refresh that crashed after moving is not mistaken for local work.
- [ ] Refresh order: ask everything, take the claim, read again, stop dev, fetch the head and the base
      branch without moving a ref, `checkout --detach --no-overwrite-ignore`, move Codev's refs, update
      the row with `setup_state` `none`, remap the comments, set up. Until the checkout succeeds nothing
      has changed except that dev is stopped.
- [ ] Each later step is safe to repeat. `refresh` at the same head finishes a run that stopped: it
      updates the base ref and `base_ref` (the PR may have been retargeted; not for a merged PR, rule 3),
      remaps, and runs setup unless it completed at this commit.
- [ ] A comment in `review-loss.ts` and in `commands/check/worktree.ts` points each at the other, and one
      test runs both on an ordinary worktree, so the rules they share cannot drift.
- [ ] **Remove**, as D6. Refuses on a git lock, from inside the worktree, when any process but its own dev
      server uses it, or when that cannot be read. Users are read again after dev stops.
- [ ] Remove order: folder (`removeWorktreeDirectory`, which never follows a link), git's entry for this
      path, the two refs, the queue file, the row last. A failure names what is left. Every step accepts
      that its target is already gone.
- [ ] Both need Tower, and tell it to refresh the overview when done, as `afx cleanup` does.

#### Acceptance Criteria

- [ ] D5's and D6's rules hold, including the spec's test scenarios 7 and 9.

#### Test Plan

- **Unit**: each kind of loss alone and together.
- **Integration**, real git: a refresh that moves and runs setup again; each refusal leaves HEAD, refs,
  files and row as they were; an ignored file the new commit tracks; a reviewer's own branch, with and
  without commits; a fork asked again; dev running; a merged PR keeps its base ref; a kill after each
  step, then a second run. Remove: each question and refusal; the loss list changing during the
  question; every link's source still intact; nothing outside D6's list gone.
- **Windows**: junctions, hard links and copies; a busy file named in the error.

### Phase 6: Served review worktrees, PR state, and workspace remove and export

**Dependencies**: Phases 2, 4, 5

#### Objective

Tower serves review worktrees, and commands that act on a whole workspace handle them correctly.

#### Files to Create / Modify

- Modify `packages/types/src/api.ts`, `packages/types/src/index.ts` (`OverviewReviewWorktree`,
  `OverviewData.reviewWorktrees`), `AF/servers/overview.ts`, `AF/commands/pr.ts` (list shows the PR state)
- Modify `AF/commands/workspace-remove.ts`, `AF/servers/workspace-removal.ts`,
  `AF/lib/workspace-removal-contract.ts`
- Modify `AF/lib/workspace-export/walk.ts`, `AF/commands/workspace-export.ts`
- Tests: create `AF/__tests__/spec-2325-overview.test.ts`, `spec-2325-rosters.e2e.test.ts`; extend
  `spec-2041-workspace-remove.test.ts`, `spec-2041-purge-route.test.ts`, `spec-2104-export.test.ts`

#### Deliverables

- [ ] `reviewWorktrees`: the row, `presence` (`present`, `missing`, `incomplete`) and `prState` (`open`,
      `merged`, `closed`, `unknown`). A Tower with this change always sends the array, so absent means an
      older one. No field may change from one fetch to the next unless something real changed: the
      extension compares the whole payload to decide whether to redraw (#2036).
- [ ] Their PR numbers join the set already given to `resolvePrStates`. A failed read is `unknown`.
- [ ] `afx workspace remove` names review worktrees apart from builders' and judges them with phase 5's
      `review-loss.ts`, so it finds what `afx pr remove` finds. It looks for queue files directly, since
      the folder may be gone. The PR's own head is not unsaved work. It purges both tables.
- [ ] `afx workspace export` leaves out `.reviews/` and says so. On the imported copy, `afx pr checkout`
      works despite git's leftover entry.

#### Acceptance Criteria

- [ ] No review worktree in any builder roster.
- [ ] No additional forge call for a review worktree whose PR is in the open list.

#### Test Plan

- **Unit**: each PR state, a failed list, a PR that fell off the list, a rate limit; a counted forge over
  a simulated idle hour with and without open-PR review worktrees.
- **End to end**, test Tower with a real review worktree and a real builder: `afx status`, the overview's
  `builders`, the machine's agents, `afx workspace list`, porch's project list, and activation refused.
- **Measured**: overview build time with none and with ten review worktrees, recorded in the review.

### Phase 7: Extension: row actions, merged rows and review worktree windows

**Dependencies**: Phases 3, 5, 6. **Extension work.**

#### Objective

Everything part A does is available from the PR's row.

#### Files to Create / Modify

- Modify `apps/vscode/src/views/pull-requests.ts`, `views/builder-diff-cache.ts`, `views/dev-format.ts`,
  `load-worktree-config.ts`, `extension.ts`, `package.json`. `views/overview-signature.ts` needs no change:
  the new field is already part of the payload it compares
- Create `apps/vscode/src/views/pull-request-row.ts` (description and `contextValue`; pure),
  `apps/vscode/src/commands/pull-request-worktree.ts`
- Modify for windows opened on a review worktree: `workspace-detector.ts`, `connection-manager.ts`,
  `terminal-resolve.ts`, `commands/dev-shared.ts`
- Tests: create `__tests__/pull-request-row.test.ts`, `pull-request-worktree-commands.test.ts`,
  `review-worktree-window.test.ts`; extend `pull-requests-provider.test.ts`, `menu-when-clauses.test.ts`,
  `contributes-commands.test.ts`, `workspace-detector.test.ts`, `workspace-dev-slot.test.ts`,
  `overview-cache-2036.test.ts`, `contextual-panel-pin.test.ts`, `contextual-panel-provider.test.ts`

#### Deliverables

- [ ] `contextValue` is `pull-request` against an older Tower, which is today's value; otherwise
      `pull-request:checkout` or `pull-request:review`, with `:posted` added when there is a last review
      (phase 12). The three existing `viewItem == pull-request` clauses become
      `viewItem =~ /^pull-request(:|$)/`, so they keep matching PR rows and never file rows.
- [ ] D9's actions, except the review ones (phases 8 and 12). Run and Stop Dev use the existing
      `codev.hasDevCommand` key. Run Worktree Setup uses a new `codev.hasWorktreeSetup` key, set at the
      same place from the same config read.
- [ ] Checkout, setup, refresh and remove run the CLI in a visible terminal at the main workspace root.
      Only a numeric id is ever put in the command. Dev uses the existing `startDevForTarget`, which does
      not run the CLI. So every way to start dev for a PR first checks that the worktree is present and
      calls `mayRunPullRequestCode` on the served row: the row action, a review worktree window's own dev
      action, and switching or restarting dev.
- [ ] Review worktrees whose PR is not in the open list follow the open rows. Their files are listed from
      Codev's own refs, with no forge call and no fetch. Reveal and file navigation find them too.
- [ ] Descriptions cover D9's labels, `state unknown` and `incomplete`. A row is redrawn when its diff
      loads a head other than the worktree's, so `update available` appears.
- [ ] A window opened on a review worktree attaches read-only to the parent, hides what a builder
      worktree window hides, and has the PR as its dev target.
- [ ] That includes the Codev panel's Attention list, which would show the parent's builders and gates
      (#1809). The window passes `pr#<id>` as the panel's existing pin. Attention is then off, and since no
      builder id can match `pr#<id>`, no builder's queue actions appear there either; from phase 8 this PR's
      own queue does. The panel says which PR the window is pinned to. Opening a plan or spec still shows it.

#### Acceptance Criteria

- [ ] Without `reviewWorktrees` in the overview, rows and menus are as they were.
- [ ] Builder rows and menus are unchanged: their tests pass unedited.

#### Test Plan

- **Unit**: every menu clause against every row value, and against file and folder rows; description for
  each state; each command's exact terminal text and folder, including from a review worktree window; a
  merged row's file list makes no forge call; each way to start dev is refused for an unconfirmed fork.
- **Unit, the panel**: pinned to `pr#42`, it posts no Attention, and drops the diff and terminal of
  `42`, `pr-42` and `builder-pir-42`.
- **Unit, redraw**: two fetches of an idle workspace with review worktrees give the same signature; a new
  head, setup state or PR state gives a different one.

### Phase 8: Extension: worktree diffs, comment lenses and the PR queue

**Dependencies**: Phases 4, 7. **Extension work.**

#### Objective

The reviewer comments on the PR's real files, and the comments last.

#### Files to Create / Modify

- Create `apps/vscode/src/review-queue/owner.ts` (`reviewOwner`), `review-queue/backends.ts` (the two
  backends), `pr-review/files.ts` (registers a review
  worktree's files), `pr-review/anchor.ts` (line mapping through git)
- Modify the shared components: `diff-inject-codelens.ts`, `comments/builder-review.ts`,
  `review-queue/store.ts`, `review-queue/queue.ts`, `review-queue/submit.ts`, `review-queue/feedback.ts`,
  `review-queue/overview-nudge.ts`, and for the Code Review list `contextual-panel/code-review.ts`,
  `contextual-panel/panel-provider.ts` and `contextual-panel/webview/main.ts`
- Modify `apps/vscode/src/commands/view-diff.ts`, `commands/diff-nav.ts`, `comments/plan-review.ts`,
  `markdown-preview/preview-provider.ts`, `commands/review.ts`, `views/pull-request-row.ts`, `extension.ts`,
  `package.json`
- Tests: create `__tests__/pr-review-files.test.ts`, `pr-review-codelens.test.ts`,
  `pr-review-comments.test.ts`, `pr-review-store.test.ts`, `pr-review-anchor.test.ts`; extend
  `pull-request-diff.test.ts`, `pull-request-nav.test.ts`, `contributes-review-queue.test.ts`,
  `preview-edit-delete.test.ts`, `plan-review-append.test.ts`; create `review-marker-gate.test.ts`

**The same components as builder comments, by the owner's decision.** One registry, lens provider, comment
controller, `ReviewQueueStore`, set of commands and Code Review list serve both. They are keyed by one
string today, the builder id. A PR uses `pr#<id>` there, which no builder id can equal, and one helper,
`reviewOwner(key)`, says which kind a key is. Only these depend on the kind:

| Part | Builder | PR |
|---|---|---|
| Queue file, read and written by the store | `.codev/pending-comments.json`, code unchanged | `.reviews/pr-<id>.comments.json`, through phase 4 (D10: a PR cannot supply it there) |
| Which files take comments | Files opened from a diff | Every tracked file of the review worktree |
| Comment or forward | By `codev.diffCodelensMode` | Always a comment: there is no local prompt |
| Line numbers | As in the file | As in the commit, so a refresh can move them |
| Submit Review | Types into the prompt | The preview (phase 12) |

**Inside the store.** `ReviewQueueStore` keeps its cache, events and watcher wiring, and gets one
`QueueBackend` per owner kind, chosen once by `reviewOwner(key)`. Its methods hold no conditions on the
kind. A backend says where a key's file is, which key a file belongs to, how to read it and how to change it.

| In the store today | Builder backend | PR backend |
|---|---|---|
| `builderIdForQueuePath`: the folder two levels up is the worktree, and is registered | The same code, moved | `pr-42.comments.json` is `pr#42`. Registers nothing |
| `handleExternalEvent` and `loadState`: a file that cannot be read or parsed is an empty queue | The same | An error for that key, never zero comments. Only a missing file is empty |
| `mutate`: read, change, write, then `ensureExclude` | The same | Phase 4's locked change, which keeps `submission` and `lastReview`. No `ensureExclude`: checkout did it |
| `markSent`, `clearSent`, `getSent` | The same | Not part of it. `getSent` is always empty for a PR, and the other two refuse |

The comment controller also registers a worktree for each file it handles (`registerEntryWorktree`). For a
PR key it does not: a PR's queue path comes from the workspace root and the key alone, so nothing can point
it into the checkout.

The other risk is code outside the store that takes every key for a builder. Each reader of the registry and
the store was listed by search, and its answer for a PR is a deliverable below.

#### Deliverables

- [ ] When the review worktree is at the loaded diff's head, a file row opens the merge base against the
      worktree file. Otherwise it opens the read-only diff. Next and previous file still work.
- [ ] Comment lenses, gutter `+` and the context-menu action on every tracked file of a review worktree,
      however it was opened: opening one registers it. Single-change lenses only for files in the PR's
      diff. Starting a builder's View Diff, which replaces the registered files, keeps the PR's.
- [ ] Never a forward for a PR, whatever the mode: lenses say Comment, the comment box's button queues, and
      the forward commands, keys and mode switch are not offered on PR files. They use their own context
      key, `codev.activeEditorIsPullRequestFile`.
- [ ] **Refused, not only hidden**, since the command palette and the Stream Deck reach a command without its
      menu clause. With a PR key, `codev.forwardSelectionToBuilder`, `forwardCurrentFileToBuilder`,
      `forwardCurrentHunkToBuilder`, `forwardCursorContextToBuilder` and the `forwardToBuilder` they share
      return early and say: "This is a pull request's file, so there is no local builder to forward to. Use
      Comment instead." Re-send and Mark Delivered also return early.
- [ ] The other readers of the registry: file navigation goes to the PR's next file; the sidebar reveals the
      PR's row; no `builder-active` event is sent. A queue change on a PR does not ask Tower to refresh, since Tower does not serve that count and
      each refresh makes forge calls.
- [ ] The Codev panel's Code Review list shows a PR's pending comments, with Submit and Discard, when one of
      its files is in front. Clicking one opens the PR's diff at that line: `openBuilderDiffLocation`, behind
      the list's command `codev.openBuilderFileLocation`, learns PR keys. The empty list stops saying "this
      builder's diff". A PR queue that cannot be read says so there, not "No pending review comments". In a
      review worktree window the pin from phase 7 lets exactly that PR's queue through.
- [ ] Known limit of that list: its rows carry file, line and text only, so outdated and locked comments look
      like any other there. The editor threads and the preview say which they are.
- [ ] **Stream Deck on a PR's file**, for that surface's owner. Its comment gestures (`feedback-file`,
      `feedback-hunk`, `feedback-selection`) open the comment box and then queue, as on a builder diff; the
      dial may still read "send" in forward mode. The relayed `forward-hunk`, `forward-file` and
      `forward-selection` are refused with the message above. `send-queue` with a builder's id is unchanged.
- [ ] **No `REVIEW` marker is ever written into a review worktree.** Such a comment would never reach the PR,
      and the changed file would block every refresh. Three places write markers, and all three are off for
      a path inside one, by the path rule:
      - the plan-review gutter comments, in `isEligibleDocument`;
      - the Markdown Preview's add, edit and delete. The check is in the host's message handler, which every
        one of them passes through, remote canvas commands included. The preview's comment box itself stays,
        since the canvas has no read-only mode. So the refusal says to comment in the editor instead and
        offers **Copy Text**, and nothing typed is lost;
      - the **Codev: Add Review Comment** command, which has no path check today.
- [ ] Lines are recorded as in Codev's head ref. A line only in the reviewer's edit, an unsaved file, and
      a file that is not in the commit are refused with the reason, and the text stays in its box.
- [ ] The lens at the top of a file comments on the whole file. Such a thread has no range and shows at the
      top, as builder file comments do.
- [ ] Threads show at the line's present position. Outdated ones say so.
- [ ] Edit, delete and Discard Review Comments. Locked comments say why they cannot change.
- [ ] No third comment controller: PR threads belong to `codev-builder-review`. Its wording is fixed per
      controller, so two texts become neutral: the comment box's prompt and placeholder, which say "builder"
      today, and the label "Codev Builder Review", shown in the Comments view, which becomes "Codev Review".
      These are the only visible changes for builders, and the PR lists them for the changelog.
- [ ] The store also watches `.reviews/pr-*.comments.json` under the parent workspace, and loads those files
      at start as it does builders'. In a review worktree window that is outside the open folder, where VS
      Code watches one level only; this pattern needs only one. The row shows the pending count.

#### Acceptance Criteria

- [ ] Builders see no change beyond those texts: the same lenses in both modes, the same queue file bytes, the
      same Submit, Re-send and Mark Delivered. Their behaviour tests pass unedited. Only expectations about
      the texts and the menu clauses may change, and the PR lists each one.
- [ ] A queue-named file or `.codev/pending-comments.json` committed by a PR adds no comment.

#### Test Plan

- **Unit**: each refusal; mapping with edits above, on and below the line; two stores on one file; a
  reload; remap after a refresh; a tracked, an untracked and an ignored file; no builder command ever
  receives a PR id.
- **Unit, markers**: each of the three writers, on a spec inside a review worktree, changes nothing; on the
  same spec in main and in a builder worktree it works as before.
- **Unit, builder regression** (create `review-owner-regression.test.ts`), with a builder diff and a PR file
  open together and the same number in both ids: each comment reaches only its own queue; the builder file
  is byte for byte what it was before this change; forward still reaches the builder's prompt; discarding
  or submitting one leaves the other alone; palette Submit Review offers both by name.
- **Unit, the store's PR backend**: `pr-42.comments.json` maps to `pr#42` and registers no worktree, from the
  watcher, the start-up scan and the comment controller alike; a PR queue that cannot be parsed is shown as
  an error, at load and when it changes on disk, and its bytes are untouched after an add is tried; add,
  edit and remove through the store leave `submission` and `lastReview` as they were.
- **Unit, readers**: every registry and store reader listed above, given a PR key, never calls a builder
  terminal or builder lookup. The four forward commands, `forwardToBuilder`, Re-send and Mark Delivered are
  called **directly** with a PR file in front, since the menus are not what protects them.
- **Unit, menus**: no forward or plan-review action on a PR thread.

### Phase 9: Forge concept `pr-review`

**Dependencies**: None

#### Objective

Post one review, or find it again by its key, on each supported forge.

#### Files to Create / Modify

- Modify `packages/codev/src/lib/forge-contracts.ts` (input and output types), `packages/codev/src/lib/forge.ts`
  (`KNOWN_CONCEPTS`; `CODEV_REVIEW_FILE` in `PATH_INPUTS`)
- Create `packages/codev/scripts/forge/{github,gitlab,gitea}/pr-review.sh` (executable)
- Tests: create `packages/codev/src/__tests__/spec-2325-pr-review-scripts.test.ts`; extend
  `forge.test.ts`, `forge-windows-launcher.test.ts`

#### Deliverables

- [ ] D13's contract. Each script captures a call's output before parsing it, checks its shape, and
      declares `# forge-executable:`. Linear and Jira fall through to GitHub's script, as their other PR
      concepts do.
- [ ] Every JSON body goes to the CLI on stdin (`gh` and `glab` `--input -`, `tea` `-d @-`), never as an
      `@file` argument: Git Bash on Windows does not reliably convert a path after `@`.
- [ ] **Room for two later additions, neither built here.** The input is a typed union on `action`:
      - *A verdict* (approve, request changes) would be an optional field of `post`. Today a post has none
        and means "comment only", so existing input keeps its meaning.
      - *A reply to a thread* would be a third `action` with its own fields. `find` and `post` do not change.

      A script fails on an `action` it does not know, so a new one is never mistaken for a post.
- [ ] **GitHub**: one `POST …/pulls/<n>/reviews` with `event: COMMENT` and the commit. Ranges are sent as
      ranges. `start_line` is left out when it would equal `line`, which GitHub rejects.
- [ ] **GitLab**: checks that the merge request's head is the expected commit, refuses on existing drafts
      (rule 2), stages one draft per comment and one for the review text, then publishes. Publishing
      returns no body, so it reads the notes for its marker to get the URL. On a failure before publishing
      it deletes the drafts it made. A range goes on its last line and says its lines.
- [ ] **Gitea**: one review with `new_position`; ranges as on GitLab. `tea api` exits 0 on an HTTP error,
      so the answer's shape decides.
- [ ] `post` looks for the key first. `find` reads every page.
- [ ] The GitLab and Gitea headers say they are not verified against a live server.

#### Acceptance Criteria

- [ ] Each script sends exactly the expected body for: line, range, context line, renamed file, text only.

#### Test Plan

- **Integration**, fake CLIs that record calls and serve recorded answers: post; find on page 2; find
  nothing; an existing key returned and not posted again; an HTTP error body; a failure half way through
  GitLab's drafts leaves none behind; existing GitLab drafts stop it; an unknown `action` fails; bodies
  with quotes, backticks, newlines and non-ASCII text.

### Phase 10: Tower routes: review context and posting

**Dependencies**: Phases 2, 9

#### Objective

Tower posts exactly what it is given, once, and says honestly when it does not know the result.

#### Files to Create / Modify

- Create `AF/servers/pr-review.ts`; modify `AF/servers/tower-routes.ts`
- Modify `packages/types/src/api.ts`, `packages/types/src/index.ts`, `packages/sdk/src/tower-client.ts`
- Tests: create `AF/__tests__/spec-2325-review-routes.test.ts`, `spec-2325-review-routes.e2e.test.ts`;
  extend `packages/sdk/src/__tests__/tower-client.test.ts`

#### Deliverables

- [ ] `GET /api/pr/review-context`: whether the concept is available and why not, the posting account, the
      head and the base branch. On a Linear or Jira project the account comes from GitHub's script.
- [ ] `POST /api/pr/review` with `action: post`: checks input and limits (100 comments, 60,000 characters
      each and for the review text), reads the PR again, and answers `changed` without posting when the head or base differs.
- [ ] The same route with `action: find`: takes only the key, and answers `found` with the URL,
      `not-found`, `unsupported`, or `unknown` when the forge cannot be asked. It never reads the head or
      base and never answers `changed`, so an unsettled post can be settled after the author pushes.
- [ ] One request per PR at a time, `post` or `find`. A second gets `busy`.
- [ ] The input file is in a private temporary directory, removed afterwards.
- [ ] How a `post` result is decided:

  | The script | Then | Answer |
  |---|---|---|
  | Succeeds with a URL | | `posted` |
  | Fails, not by timeout | `find` finds it | `posted` |
  | Fails, not by timeout | `find` finds nothing | `failed`, with the forge's words |
  | Times out | `find` finds it | `posted` |
  | Times out | anything else | `unknown`: it may still arrive |
  | Fails | `find` fails too | `unknown` |

- [ ] The route takes up to 32 MB, since 100 full-size comments pass the 1 MB default. The post may run
      for 120 seconds, and the client waits longer than that.

#### Acceptance Criteria

- [ ] Both routes need the local key, like the other non-public ones.

#### Test Plan

- **Unit**: every row of the table; changed head; changed base; busy, including a `find` during a `post`;
  disabled concept; each limit; each `find` answer, and `find` after the head moved.
- **End to end**, test Tower with a forge override that records posts: a post whose answer is lost,
  followed by `find`, leaves one review; no key gives 401.

### Phase 11: Find the builder that owns a PR

**Dependencies**: Phase 2

#### Objective

Name the owning builder's address on this Tower or another, or say why it is not known.

#### Files to Create / Modify

- Create `AF/servers/pr-owner.ts`, `AF/utils/repository-identity.ts`
- Modify `AF/servers/tower-routes.ts`, `packages/types/src/api.ts`, `packages/types/src/index.ts`,
  `packages/sdk/src/tower-client.ts`
- Tests: create `AF/__tests__/spec-2325-repository-identity.test.ts`, `spec-2325-pr-owner.test.ts`,
  `spec-2325-pr-owner.e2e.test.ts` (on `helpers/two-towers.ts`)

#### Deliverables

- [ ] `GET /api/pr/builders`: D12's three steps, stopping at the first that finds one. A fork or unknown
      origin has no owner.
- [ ] Step 1 and 2 use the recorded branch (`getBuilders`) and the PR number porch recorded
      (`discoverBuildersWithStatus`). Step 3 uses the existing `machine` and `agents` reads, both under the
      `read` grant: the first gives each workspace's repository, the second each builder's PR.
- [ ] Other Towers are read together, within 10 seconds in all. Each one not read is returned with its
      reason.
- [ ] Addresses are written with the sdk's `tryFormatAddress`, so they are the ones `afx send` takes. When
      two workspaces on the other Tower share a name, the address would be ambiguous, so that builder is
      reported as not addressable instead of guessed.
- [ ] `sameRepository` compares host and path for `https`, `ssh` and `git@host:path` spellings.

#### Acceptance Criteria

- [ ] No change to what one Tower may read of another: no new read, field or grant.

#### Test Plan

- **Unit**: each step; a tie; the order; `builder/<id>` with no PR recorded; a fork with that branch name.
- **End to end**, two test Towers: found with the grant; named with its reason without it, and when
  offline; the address returned is accepted by the send route.

### Phase 12: Extension: Submit Review preview, posting and the message

**Dependencies**: Phases 8, 10, 11. **Extension work.**

#### Objective

The reviewer sees exactly what will be sent, confirms once, and the author gets it.

#### Files to Create / Modify

- Create `apps/vscode/src/pr-review/submission.ts` (grouping, text, payload; pure),
  `pr-review/submit.ts` (the flow), `webviews/pull-request-review-panel.ts`,
  `webviews/pull-request-review.template.ts`
- Modify `review-queue/submit.ts` (a PR key goes to the preview), `views/pull-request-row.ts`, `extension.ts`,
  `package.json`
- Tests: create `__tests__/pr-submission.test.ts`, `pr-submit-flow.test.ts`,
  `pull-request-review-template.test.ts`; `submit-review.test.ts` passes unedited

Submit Review is the same command as for a builder, from the same places: the palette, the Code Review list,
and here also the PR's row. For a builder it does what it does today. For a PR it opens the preview.

**Why the preview has a panel of its own, and is not in the Codev panel.** The list of pending comments *is*
in the Codev panel, for PRs as for builders. Only the confirm is separate. It is the safeguard, so it must
stay as it is until the reviewer answers it.

- The Codev panel shows whatever editor or terminal last had focus, and has no selection of its own
  (`contextual-panel/panel-provider.ts`). A reviewer who opens a file to check a comment, or clicks a
  terminal, would lose the preview half way through.
- It is a narrow bottom panel. The preview has to show up to 100 comments in full, with the recipient and
  the confirm button.

The panel is plain HTML with a strict content policy, like the backlog search panel, so there is no new
webview bundle. Every value from a PR or comment is escaped.

#### Deliverables

- [ ] Grouping by D11: a fresh base fetch and merge base, a three-line-context diff, and all lines of the
      comment on the new side of one hunk. Everything else goes in the text with its reason. A comment
      whose commit is not the head counts as outdated.
- [ ] The preview shows D11's items. It is usable while the owner lookup runs. No recipient is selected
      by default. A typed address is checked with the sdk's `parseAddress`.
- [ ] It says "account unknown" when the account cannot be read, and posting stays possible. Over a limit,
      it names the limit and the comment, and the confirm button is off.
- [ ] What is confirmed is the snapshot on screen. If the queue file differs from it, or Tower answers
      `changed`, nothing is posted and a new preview is needed.
- [ ] **One panel per PR.** Submit Review while that PR's preview is open shows the same panel. The host keeps
      the snapshot, so a panel that was hidden shows the same one again.
- [ ] A preview is never rebuilt by itself. When the queue no longer matches, the panel says so, turns the
      confirm off and offers **Rebuild Preview**.
- [ ] A window reload closes the panel and sends nothing: it registers no serializer, so VS Code does not
      restore it.
- [ ] Comparing the queue with the snapshot and writing `submission` as `unknown` are **one** locked queue
      change, before the post, so an edit from another window cannot fall between them.
- [ ] Then each answer settles it: `posted` removes those comments and sets `lastReview`. `failed`, `changed`, `busy` and `unsupported` clear it. `unknown` leaves it.
- [ ] With an unsettled `submission`, Submit Review first asks the forge by that key, as D11 says.
- [ ] The message goes through `client.sendMessage` only after `posted`, with D12's text and no comment
      text. Its result is shown as Tower gives it.
- [ ] Send Review Link to Builder, on rows with a `lastReview`.

#### Acceptance Criteria

- [ ] Closing the preview, or any refusal, sends nothing and keeps the queue.

#### Test Plan

- **Unit**: grouping for line, range, whole-file, two-hunk, outdated and renamed comments; the payload
  equals the preview's model; each answer's effect on the queue file; a reload between the write and the
  answer; a comment added before the retry; an edit from another window at the moment of the confirm; each
  limit; an unknown account; posted but message failed; hostile text in the template.
- **Unit, the panel's life**: a second Submit Review for the same PR creates no second panel, and for another
  PR does; hidden then shown, the snapshot is the same even after the queue changed, with the confirm off;
  Rebuild makes a new one; after a reload there is no panel, no request was made and the queue is as it was.

### Phase 13: Adopter docs, rendered check and native Windows run

**Dependencies**: All earlier phases

#### Objective

Adopters can learn the feature, and the whole of it is shown working.

#### Files to Create / Modify

- The `afx`, `runnable-worktrees` and `forge` skills, all four copies each. The two `forge` copies under
  `codev-skeleton/` are new; `spec-1280-skills-parity.test.ts` then covers that skill too
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`;
  `codev/resources/commands/forge.md`; `codev/resources/commands/codev.md` and its skeleton copy
- `apps/vscode/README.md`
- `apps/vscode/scripts/cockpit-harness/fixtures.mjs`, `cockpit-verify.mjs` and its stubs
- `.github/workflows/windows.yml`
- Tests: create `packages/codev/src/__tests__/spec-2325-docs.test.ts`

#### Deliverables

- [ ] The commands, the fork rule, what Codev does not guarantee, refresh and removal, and the
      `pr-review` contract.
- [ ] A scripted check in the isolated editor and Tower: check out from the row, run dev, open a file,
      comment, reload, preview, post to the stub forge, remove.
- [ ] **Ready to hand to the owner before the `pr` gate:** the check's screenshots in one folder, numbered in
      the order above, with a one-page index saying what each shows; and the exact commands to open the same
      isolated editor on the PR's head for a hands-on run.
- [ ] Windows: `gh workflow run windows.yml --ref builder/spir-2325 -f purpose='Spec 2325 review worktrees'
      -f suites=true`, linked in the PR. An earlier targeted run after phase 5 (`-f filter=spec-2325`) finds
      platform problems while they are cheap.
- [ ] That workflow runs the sdk and codev unit suites, but only one test file of `apps/vscode`. So
      `.github/workflows/windows.yml` also gets the `pr-review-store` and `pr-review-anchor` tests, which
      handle paths and git. The PR says what still has no Windows run: the rest of the extension's tests,
      and the extension in a real Windows editor.

#### Acceptance Criteria

- [ ] Every command and flag in `AF/cli.ts` for this feature appears in the shipped docs.
- [ ] Bundle size before and after is recorded in the review.

#### Test Plan

- **Unit**: the docs test; the existing skill parity test.
- **Manual, needs the owner's word first**: one real review posted with `gh` on this project's own PR. It
  is visible to others, so I ask main before doing it. Without it, the review says GitHub posting was
  tested against recorded answers only.

## Every success criterion and its test

Test names are short for `spec-2325-<name>.test.ts` unless a full name is given.

| Spec criterion | Phase | Test |
|---|---|---|
| Checkout: detached at the head, setup applied, no agent | 2 | `checkout` |
| `afx dev --pr` at main's ports; swap asks | 3 | `dev.e2e`, `dev.test.ts` |
| Each D9 action from the row; none for dev or setup unconfigured | 7, 8, 12 | `menu-when-clauses.test.ts`, `pull-request-worktree-commands.test.ts`, rendered check |
| Fork or unknown: nothing until confirmed; exit 1; wrong SHA | 2 | `fork-prompt`, `checkout` |
| Fork refresh asks again first | 5 | `refresh` |
| The PR's hook never runs | 2, 5 | `checkout`, `refresh` |
| Links in the PR cause no outside write | 2 | `setup-guard` |
| `git push` fails; no local branch | 2 | `checkout` |
| Refresh moves and sets up; local changes stop it | 5 | `refresh` |
| Remove asks or refuses; only D6's items go | 5 | `remove`, `loss` |
| Merged row stays, marked, with lenses | 6, 7, 8 | `overview`, `pull-requests-provider.test.ts`, `pr-review-codelens.test.ts` |
| `git status` in main stays clean | 1, 2 | `review-state`, `checkout` |
| Two first checkouts: one worktree, one refusal | 2 | `checkout` |
| In no roster | 6 | `rosters.e2e` |
| Same forge call count when idle | 6 | `overview` |
| Lenses work; comments survive reload and refresh | 8, 5 | `pr-review-comments.test.ts`, `pr-review-store.test.ts`, `refresh` |
| A PR's own queue files add nothing | 8 | `pr-review-store.test.ts` |
| Nothing before the confirm; sent equals preview | 12 | `pr-submit-flow.test.ts`, `pr-submission.test.ts` |
| GitHub: one review, comments in their groups | 9, 12 | `pr-review-scripts`, `pr-submission.test.ts` |
| A lost answer is not posted again | 10, 12 | `review-routes.e2e`, `pr-submit-flow.test.ts` |
| Nothing when head or base changed | 10, 12 | `review-routes`, `pr-submit-flow.test.ts` |
| Two windows: both comments kept | 4, 8 | `pr-review-queue-file.test.ts`, `pr-review-store.test.ts` |
| Owner found here and on another Tower; message arrives; no grant names the Tower | 11, 12 | `pr-owner.e2e`, `pr-submit-flow.test.ts` |
| `pr-review` disabled: said, queue kept | 10, 12 | `review-routes`, `pr-submit-flow.test.ts` |
| Builder rows, lenses, queue and submit unchanged | 7, 8, 12 | The existing behaviour tests, unedited; `review-owner-regression.test.ts` |
| Native Windows | 5, 13 | The linked workflow runs |
| Adopter docs | 13 | `docs` |

## Build, packaging and CI

- No new dependency and no new webview bundle. The sdk gains four exports. `packages/codev` and
  `apps/vscode` already depend on it at run time.
- The scripts ship with `packages/codev/scripts`. `bugfix-693-forge-exec-bit.test.ts` checks that they are
  executable.
- `*.e2e.test.ts` files need the built Tower. CI's `test.yml` already runs them with
  `vitest.e2e.config.ts`. Porch's phase checks run the unit suite only, so I run each phase's end-to-end
  tests myself before `porch done`.
- An older extension ignores the new overview field. A newer extension with an older Tower shows today's
  view.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Sharing setup code changes builder setup | Medium | High | The guard is optional and builders pass none; their tests stay unedited |
| Sharing the comment components breaks builder review, or sends PR feedback to a builder | Medium | High | One helper decides the kind; every reader is listed with its answer; a regression test runs both at once |
| Another branch takes migration 33 first | Medium | Low | Renumber at the merge; a test fails when two steps share a number |
| A step killed part way leaves a state no command accepts | Medium | Medium | The row is first in and last out; tests kill after every step |
| An editor or language server on the folder blocks removal | High | Low | Intended; the message names the process |
| GitHub rejects an anchor the local diff allowed | Medium | Medium | Same merge base and context as GitHub; a rejection keeps the queue and shows its words |
| The GitLab or Gitea script is wrong on a live server | Medium | Medium | Recorded answers, an honest header, and a failure that keeps the queue |
| PR text reaches a terminal or the preview as code | Low | High | `printable` in the terminal, escaping and a strict policy in the panel, only a numeric id in commands |
| The change is large to review | High | Medium | Three parts that stand alone; the architect can ask for a PR after phase 7 |

## Documentation Updates

- Phase 13: the adopter docs listed there.
- Review phase: `codev/resources/arch.md` (review worktrees, the two tables, the `pr-review` concept, the
  routes) and `lessons-learned.md`. The hot files change only if a fact there becomes wrong: "Worktrees in
  `.builders/`" may need a word about `.reviews/`.
- Changelog entries are added outside this PR, by the usual process.
