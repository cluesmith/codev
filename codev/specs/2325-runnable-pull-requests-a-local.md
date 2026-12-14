# Specification: Runnable pull requests, and review feedback that reaches the author

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
Keep implementation phases, file paths, code, and "first we will… then we will…"
out of the spec — those belong in codev/plans/<id>-*.md.
-->

Issue: #2325. The issue has no Baked Decisions section; it lists requirements and open questions.
Every open question is answered here, under [Decisions](#decisions).

Terms used throughout:

- **PR**: a pull request, or a merge request on GitLab.
- **Review worktree**: the local checkout of a PR's head commit that this spec adds.
- **Reviewer**: the human at the editor or terminal.
- **Fork PR**: a PR whose head repository is not its base repository, or whose forge does not say.

## Problem Statement

A reviewer can read a PR's diff in the sidebar's Pull Requests view (#2008). They cannot run it, and
they cannot send review feedback to its author from there.

This hurts most when builders run on several Towers. A builder on another machine has no worktree
and no terminal on the reviewer's machine. The reviewer must either reach that machine and forward
every port the stack opens, or check the branch out by hand with none of Codev's worktree setup.

Review comments have the same gap. The comment lenses, the per-builder queue (#1037) and Submit
Review all need a builder worktree and a builder terminal on this machine. A contribution from
someone with no builder at all has no route for feedback in Codev.

Affected: anyone reviewing a PR whose author is not a builder on their own machine.

## Current State

Read in the source for this spec.

- **The Pull Requests view** lists the overview's open PRs. An expanded row fetches the head commit
  by SHA into `refs/codev/pr/<id>/head` and shows a diff between two commit blobs. Nothing is
  checked out and nothing runs. The diff deliberately registers no lenses.
- **`afx dev <builder|main>`** and **`afx setup <builder>`** resolve their target from builder rows.
  Setup links `.env`, `.codev/config.json` and the `worktree.symlinks` entries, copies
  `.codev/config.local.json`, and runs `worktree.postSpawn`. Dev runs `worktree.devCommand` in a
  Tower terminal labelled `Dev: <id>`; that label is how the CLI finds the running one. The
  extension finds it from its own window's terminals.
- **`.builders/` is a roster.** The overview, `afx status`, porch, cleanup, export and others list
  that folder, and any directory in it is shown as a builder.
- **The comment queue** is `<worktree>/.codev/pending-comments.json`. Submit Review types the batch
  into the local builder's prompt without Enter.
- **The forge scripts** can view a PR (`pr-view`, which reports the head SHA) and comment on an
  issue. None posts a review or line comment, and none says whether a PR is from a fork.
- **`afx spawn --branch`** builds a worktree on a remote branch and starts an agent on it. It checks
  out the branch itself, so a push from it goes to the author's branch.
- **Cross-Tower**: `afx send afx://…` delivers to another Tower. With a read grant, Tower can read
  another Tower's workspaces (with their `origin` URL) and builders (id and PR number).

Git behaviour tested for this spec (git 2.54):

| Test | Result |
|---|---|
| `git checkout` inside a worktree, with a relative `core.hooksPath` such as `.husky` | Runs the `post-checkout` hook **from the PR's own tree** |
| The same with hooks disabled for that command | No hook runs |
| `git checkout` to a commit that tracks a file the worktree has as an ignored file | Silently overwrites the file |
| The same with `--no-overwrite-ignore` | Stops, names the file, changes nothing |
| `git push` on a detached HEAD | Refused by git |

## Desired State

A reviewer right-clicks a PR and chooses **Check Out for Review**. Codev makes a detached checkout
of the head commit and applies the project's worktree setup. The row then offers Run Dev, Stop Dev,
Run Worktree Setup, Open Worktree in New Window, Open Worktree Folder, Refresh and Remove. The stack
runs on the reviewer's own machine at the usual ports. `afx pr` does the same without the editor.

With the checkout in place, the PR's file rows open against the real files, with comment lenses.
Comments queue per PR. **Submit Review** shows a preview of exactly what will be sent, to whom and
under which account. After a confirm, Codev posts one review on the PR and, if the reviewer chose
it, sends the owning builder a short message pointing to that review, on this Tower or another.

For a fork PR, Codev creates no checkout until a human has confirmed that its code may run.

## Decisions

### D1. Where review worktrees live

`<workspace>/.reviews/pr-<id>/`, where `<id>` is the forge's PR number.

- Outside `.builders/`, so no reader of that folder can take one for a builder.
- Inside the workspace, so links, editor search exclusions and volumes behave as for builders.
- `.reviews/` is hidden from git through the managed block Codev already keeps in the repository's
  shared `info/exclude`. No committed `.gitignore` change is needed. New projects also get the
  entry in their generated `.gitignore`.
- If `.reviews/pr-<id>` exists and Codev has no record of it, checkout refuses and names the path.
  It is never adopted or deleted.

One shared path rule recognises a path inside `.reviews/pr-<id>/` for both Tower and the extension,
as one does for `.builders/<id>/`. Tower refuses to activate such a path as a workspace. An editor
window opened there behaves as a builder worktree window does: it belongs to the parent workspace,
and its dev target is the PR.

### D2. State

A new `review_worktrees` table in `global.db`, created by a migration:

| Column | Meaning |
|---|---|
| `workspace_path`, `pr_id` | Primary key. `workspace_path` is never NULL |
| `worktree` | Absolute path |
| `title`, `url`, `author`, `head_ref`, `base_ref` | As `pr-view` reported at the last checkout or refresh |
| `head_sha` | The commit Codev last checked out |
| `fork` | 1 for a fork PR, including "the forge did not say" |
| `fork_confirmed_sha` | The head a human confirmed; NULL for a PR that is not a fork |
| `setup_state`, `setup_sha` | `none`, `running`, `done` or `failed`, and the commit it ran at |
| `op`, `op_pid`, `op_started_at` | The operation in progress, or NULL |
| `created_at`, `updated_at` | |

The PR's open, merged or closed state is **not** stored. It is read from the forge (D6).

The `afx pr` commands create, change and remove rows, as `afx spawn` and `afx cleanup` do for
builders. Tower serves them. The extension never writes the table or the worktree's git state: it
runs the CLI in a visible terminal, as Run Worktree Setup does today. Prompts therefore exist once.

**Two at once.** An operation claims the row's `op` in one transaction. A second operation on the
same PR is refused, naming the first. A claim whose process is no longer running is taken over. A
crash part way leaves a row that `afx pr list` shows as incomplete, and that `checkout` (resume) or
`remove` can act on.

**Disk and record disagree.** A row whose directory is gone is shown as `missing`; `checkout`
recreates it and `remove` clears the record.

### D3. The trust boundary

Setup and dev run the PR's code with the workspace's env files linked in.

- **A PR from the same repository** can be checked out without a question. Its author already has
  push access. Nothing happens without the reviewer's explicit action.
- **A fork PR** needs an explicit confirmation **before any checkout exists**. The gate is on the
  checkout and not only on setup, because editor extensions can run configuration files from a
  folder as soon as its files are open, and a folder inside a trusted folder inherits that trust.
- The prompt says what is at stake, in this form, and proceeds only when the reviewer types the PR
  number. Anything else aborts and changes nothing.

  ```
  PR #42 is from a fork: someone/codev, by @someone.
  Checking it out lets its code run on this machine:
    - setup runs its install scripts, and dev runs its code
    - with your env files linked in: .env, packages/web/.env
    - your editor may run configuration files it contains
  Commit: 3f2a…(full SHA)
  Type 42 to allow this commit to run, or press Enter to cancel:
  ```

- The confirmation covers **that commit only**. A refresh to a new head asks again, before the
  worktree moves.
- Without a terminal to ask in, the command refuses. A human's decision can be passed as
  `--a-human-allows-fork-code <full head SHA>`, which is refused if the head is different. As with
  `afx peer grant`, an agent uses it only to relay a human's decision.
- If the forge does not report whether the PR is a fork, it is treated as one, and the prompt says
  that the origin is unknown.

What Codev guarantees on its own side, for every PR:

- `postSpawn`, `devCommand` and `symlinks` are read from the **workspace's** configuration, never
  from the PR's tree.
- Every git command Codev runs to create or move a review worktree has hooks disabled and does not
  recurse into submodules.
- Before linking or writing inside the worktree, Codev checks that the real parent directory is
  still inside it. A PR that commits a symbolic link cannot redirect a write. Such an entry is
  skipped with a warning.

What it does not guarantee: once code is allowed to run, Codev does not sandbox it. The links are
the reviewer's real env files.

### D4. The checkout

- A detached HEAD at the head commit the forge reports, fetched by SHA from `origin`, as the
  Pull Requests view does. No local branch is created and no upstream is set. A plain `git push`
  is refused by git. A reviewer who names a branch on the command line can still push, if they have
  the access; Codev does not prevent that.
- Codev holds the commit under its own ref, `refs/codev/review/<id>`, separate from the view's refs
  so that the view's pruning cannot race it.
- A forge that does not report the head SHA, a shallow clone, or a host that refuses to serve the
  commit is an error with its cause. There is no fallback to another commit.
- Checkout refuses a PR that is merged or closed.

### D5. Staying current

`afx pr refresh <id>` reads the head from the forge.

1. **Same head**: says so, and runs setup only if it has not completed at this commit.
2. **New head**: refuses, changing nothing and naming each cause, if the worktree has uncommitted
   changes, untracked files that are not ignored, or local commits. If dev is running from it, the
   command asks to stop it; without a terminal it refuses.
3. Asks the fork question again if it applies, then moves the worktree without overwriting ignored
   files. If the new commit tracks a file that is present as an ignored file, it stops and names it.
4. **Runs setup again, every time the head moved.** Codev cannot know what a project's `postSpawn`
   depends on: a lockfile, but equally a migration or a generated file. `--no-setup` skips it and
   records `setup_state` as `none`.

Setup that fails leaves the worktree at the new commit with `setup_state` `failed`, shown on the row.
`afx setup --pr <id>` runs it again. Dev is not blocked by a failed setup, as for builders.

The row shows that a refresh is available when the PR's head, as loaded for the view's diff, differs
from `head_sha`. Codev never refreshes by itself.

### D6. When the PR merges or closes, and removal

**Nothing is removed automatically.** The row stays in the view, marked `merged`, `closed` or
`state unknown`, with Remove available. A PR that only fell off the end of the open list (the GitHub
list stops at 30) reads as open and stays too.

The state comes from the overview's lists and the PR-state cache Tower already uses for gates. Only a
checked-out PR that neither holds costs one `pr-view`, under that cache's existing expiry and
rate-limit rules. There is no new timer. A failed list never reads as "closed".

`afx pr remove <id>` removes the worktree folder, its git worktree entry, `refs/codev/review/<id>`,
the PR's queue file and the row. It touches nothing else. It first lists every one of these that
applies:

- changed, staged or untracked files that are not ignored;
- ignored files matching `cleanup.keepIgnored`, and files Codev copied (where it could not link)
  that now differ from the source;
- commits that no other ref holds;
- review comments not yet posted.

With any of them, it asks before discarding; without a terminal it refuses unless `--discard` is
given. It reads them again just before removing and stops if the list has changed. Other ignored
files, such as installed dependencies, are removed without asking.

It refuses outright, `--discard` or not, when a git worktree lock is set, when it runs from inside
the worktree, when a process other than its dev server uses the worktree, or when that cannot be
read. It offers to stop the dev server. Links are unlinked and never followed, on every platform. A
removal that fails part way names what is left and keeps the row, so it can be run again.

`afx pr remove --finished` does this for every review worktree whose PR is merged or closed, keeping
and naming each one that has something to lose.

### D7. CLI

| Command | Does |
|---|---|
| `afx pr checkout <id> [--no-setup] [--a-human-allows-fork-code <sha>]` | Create the review worktree and run setup |
| `afx pr list [--json]` | List them: PR, commit, setup state, dev running, PR state, path |
| `afx pr refresh <id> [--no-setup] [--a-human-allows-fork-code <sha>]` | D5 |
| `afx pr remove <id> [--discard]`, `afx pr remove --finished` | D6 |
| `afx setup --pr <id>` | Run setup again |
| `afx dev --pr <id>` | Run dev; `afx dev --stop` stops it as today |

`--pr` is a separate option so a PR id can never be confused with a builder id. Exit codes: 0 done,
1 refused by a rule here, 2 failed. All run from the main workspace root. Checkout, refresh, setup
and list work while Tower is stopped (`list` then shows dev as unknown); dev and remove need Tower.

### D8. Dev

Dev for a PR is one more target of the existing single slot. It uses the same ports as main and the
same swap question, and its terminal is labelled `Dev: pr#<id>` (`#` cannot occur in a builder id). A
review dev is the same one only if its worktree path matches too, since two workspaces can have the
same PR number. How each front end finds the running dev is unchanged, including that the extension
sees only those its own window opened.

### D9. The Pull Requests view

| Row | Actions added |
|---|---|
| No review worktree | Check Out for Review |
| With one | Run Dev, Stop Dev, Run Worktree Setup, Open Worktree in New Window, Open Worktree Folder, Refresh, Submit Review, Discard Review Comments, Remove |

- Run Dev and Stop Dev appear only when `worktree.devCommand` is set, and Run Worktree Setup only
  when `symlinks` or `postSpawn` is set. In a project without a `worktree` block the only new action
  is Check Out for Review. It runs no project command there: it links only `.env` and the Codev
  configuration, as a builder worktree gets today.
- The row's description shows the short commit, and `setup failed`, `update available`, `merged`,
  `closed`, `missing` or the pending comment count when they apply.
- Against a Tower that does not serve `reviewWorktrees`, the view is as it is today.

Review worktrees appear in no builder list, builder count, workspace list or agent count.

### D10. Lenses and the queue

- With a review worktree at the same commit as the loaded diff, a PR's file row opens the base commit
  against the worktree file and registers comment lenses, the gutter `+` and the context-menu action.
  Otherwise the row opens the read-only diff, as today.
- These files offer **comment** lenses only, whatever the codelens mode. There is no "Forward to
  Builder" on them, because there is no local prompt to type into.
- **The queue is `.reviews/pr-<id>.comments.json`, beside the worktree and not inside it.** A file
  inside the checkout could be supplied by the PR itself, and would put words in the reviewer's
  mouth. Beside it, the queue also survives a refresh and is shared by every window.

  ```json
  {
    "version": 1,
    "prId": "42",
    "comments": [
      { "id": "<uuid>", "createdAt": "<ISO>", "file": "src/a.ts", "commit": "<full SHA>",
        "lineRange": { "start": 10, "end": 12 }, "outdated": false, "body": "…" }
    ],
    "submission": { "key": "<hex>", "state": "unknown", "commentIds": ["<uuid>"] },
    "lastReview": { "url": "https://…", "commit": "<full SHA>", "count": 5, "postedAt": "<ISO>" }
  }
  ```

  `lineRange` is null for a whole-file comment. `submission` is present only while the result of a
  post is not known. A file that cannot be parsed is reported and not overwritten.
- **Lines are recorded as they are in the commit**, not as in an edited working copy. If the
  reviewer has edited the file, the line is mapped back through the local diff. A comment on a line
  that exists only in the reviewer's edit is refused with that reason. An unsaved file must be
  saved first.
- **On refresh**, each comment is mapped through the diff from its commit to the new one. If its
  lines are unchanged, its line numbers and `commit` are updated. If they changed, or the file is
  gone, the comment is kept as written and marked `outdated`. No comment is dropped.

### D11. Submit Review for a PR

**The preview.** Submit Review opens a preview showing: the PR and its repository; the forge account
that will post; the commit; every comment, in two groups, **on lines** and **in the review text**,
with the reason for each in the second; and the message and recipient, if any. The confirm button
says what it does, for example `Post 5 comments` or `Post 5 comments and message spir-42`. What is
sent is what the preview showed. If the queue changes first, the confirm is refused and the preview
is built again. Closing the preview sends nothing.

**One review.** The comments are posted together as one review that neither approves nor requests
changes. The author gets one notification and the reviewer one link.

**Which comments go on lines.** A comment is placed on its line when that line is on the new side of
the PR's diff, with three lines of context. Whole-file, outdated and out-of-diff comments go into the
review text, with their path, lines and commit. A forge that takes only single-line comments gets
the last line of a range, with the range stated in the comment.

**The head moved.** Tower reads the PR again before posting. If its head is not the commit in the
preview, nothing is posted, and the reviewer chooses between Refresh and **Post without line
anchors**, which puts every comment in the review text. The second is there for a reviewer who
cannot refresh yet. A push in the moment between the check and the post is not detected; the forge
then shows the comments as outdated.

**Failure and retry.** On success, the posted comments leave the queue and `lastReview` is set. On a
definite failure the queue is unchanged and the forge's error is shown. If the outcome is unknown
(a timeout, or Tower or the editor stopping), the queue is kept with `submission.state` `unknown`,
and the next attempt first looks for the review on the PR. Each review carries an invisible marker
with a key made from its comment ids, and a post whose marker is already there returns that review
instead of posting again. This prevents duplicates while the marker can be read back. It does not
cover a reviewer who submits a different set of the same comments from a second window at once; Tower
runs one post per PR at a time and refuses the second while the first runs.

### D12. Finding the builder that owns a PR

Tower looks only when a preview opens, in this order, stopping at the first step that finds one:

1. a builder in this workspace whose recorded branch is the PR's head branch, or whose recorded PR
   number is this PR;
2. the same, in other workspaces on this Tower with the same `origin` repository;
3. on the owner's other online Towers that grant this one reads: a workspace with the same `origin`
   repository and a builder in it whose PR number is this PR. A builder with no PR recorded matches
   if the head branch is exactly `builder/<its id>`.

A fork PR has no owning builder, even if its branch name looks like one. Repository URLs are compared
by host and path, ignoring scheme, user, letter case and `.git`.

Step 3 is limited to 10 seconds in all. The preview can be used while it runs. It then shows one of:
one builder, offered but **not selected by default**; several, to choose from; or none, with each
Tower that could not be read and why (offline, no grant, older). The reviewer can also type an
address, which is checked by the same address rules as `afx send`.

What another Tower says about its builders is that Tower's claim. The message holds only the PR's
link and the review's link, so a wrong match discloses nothing beyond them.

**The message** goes through the existing send route, so it obeys the inbox, the delivery gate and
the cross-Tower grants. It is sent only after the review is posted, and it carries no comment text:

> Review feedback on PR #42: 5 comments at 3f2a91c. Read them on the pull request and address them
> there: &lt;review URL&gt;

The result is reported as Tower gives it: delivered, held with its reason, waiting for the other
Tower, or refused. A failed message never undoes the review. It can be sent again from the row while
`lastReview` is there.

### D13. Contracts

**Forge concept `pr-view`** gains an optional `isCrossRepository` boolean, also on the `PRView` wire
type. GitHub reports it directly. GitLab and Gitea derive it by comparing the source and target
repositories; a deleted source repository counts as a fork. A preset that cannot tell omits it.

**Forge concept `pr-review`** (new), with typed input and output beside the other concept contracts:

- Input: `CODEV_PR_NUMBER`, and `CODEV_REVIEW_FILE`, the path of a JSON file. A file avoids quoting
  and argument-length limits on every platform.

  ```json
  { "key": "<hex>", "commit": "<full SHA>", "baseCommit": "<full SHA>", "body": "…",
    "comments": [ { "path": "src/a.ts", "oldLine": null, "startLine": 10, "line": 12, "body": "…" } ] }
  ```

  `oldLine` is the matching old-side line for an unchanged context line, which some forges need.
- Output on exit 0: `{ "url": "…", "alreadyPosted": false }`. Any other exit means it failed, with
  the reason on stderr.
- GitHub, GitLab and Gitea implement it. On GitLab, which has no single review call, it stages draft
  notes and publishes them together, deleting the drafts it made if a step fails.
- Linear and Jira projects use their code host's script, as for the other PR concepts.
- Where the concept is disabled or missing, the preview says that this forge cannot post review
  comments. Posting and the message are then unavailable, and the queue is kept.

**Tower routes** (new), behind the local key like every other non-public route:

| Route | Purpose |
|---|---|
| `POST /api/pr/review` | Post a review. Body: workspace, PR id, the concept's JSON, and `anchors: "lines"` or `"none"`. Answers `posted`, `head-moved`, `busy`, `unsupported`, `failed` or `unknown` |
| `GET /api/pr/builders?workspace=&pr=` | D12's candidates, and the Towers that could not be read |

**Overview**: `OverviewData` gains an optional `reviewWorktrees` array with the served form of D2's
row plus the PR's state. Absent means an older Tower. It is never merged into `builders`.

**Limits**: 100 comments per review, and 60,000 characters per comment and for the review text.
Submit says which limit is exceeded and posts nothing.

## Success Criteria

Runnable PRs:

- [ ] `afx pr checkout <id>` on a same-repository PR creates `.reviews/pr-<id>` with a detached HEAD
      at the forge's head SHA, with links, the configuration copy and `postSpawn` applied, and starts
      no agent.
- [ ] `afx dev --pr <id>` serves the PR's code at main's ports, and swapping with a builder or main
      asks first.
- [ ] Each D9 action works from the row. Without a `worktree` block, no dev or setup action appears.
- [ ] A fork PR, or one of unknown origin, creates no directory, ref or row until confirmed. Without
      a terminal and without the flag it exits 1. The flag with another SHA is refused.
- [ ] Refreshing a fork PR to a new head asks again before the worktree changes.
- [ ] With a relative `core.hooksPath` and a PR that ships a `post-checkout` hook, neither checkout
      nor refresh runs it.
- [ ] A PR that commits a symbolic link where a configured link's parent should be causes no write
      outside the worktree.
- [ ] `git push` with no arguments in a review worktree fails, and no local branch was created.
- [ ] Refresh moves to the new head and runs setup again. With local changes it changes nothing and
      names them.
- [ ] Remove with local changes, local commits or unposted comments asks first, and refuses without a
      terminal. After removal, only the items named in D6 are gone, and the sources of every link
      are intact.
- [ ] A merged PR's worktree remains, marked `merged`, until removed.
- [ ] No review worktree appears in `afx status` builders, the overview's `builders`, the machine's
      agents, `afx workspace list` or porch's project list.
- [ ] The forge call count over an hour of an idle open view is the same with and without open-PR
      review worktrees.

Feedback:

- [ ] Comment lenses and the gutter `+` work on a checked-out PR's files. Queued comments survive a
      window reload and a refresh.
- [ ] A PR that commits `.codev/pending-comments.json` or a file named like the queue adds no comment.
- [ ] Nothing is sent before the confirm, and what is sent matches the preview.
- [ ] On GitHub, a submit of line, range, whole-file and outdated comments makes one review, with each
      comment in the group the preview showed.
- [ ] A post whose answer was lost is not repeated by the next attempt.
- [ ] A head that moved is not posted to with line anchors.
- [ ] For a PR owned by a local builder, and for one on another Tower that grants reads and mail, the
      builder is found and the message arrives. Without the grant, the preview names the Tower.
- [ ] With `pr-review` disabled, the preview says so and the queue is kept.

Both:

- [ ] Builder rows, builder lenses, the builder queue and the builder Submit Review are unchanged.
- [ ] The platform-dependent parts pass on the native Windows workflow.
- [ ] The documentation shipped to adopters (the `afx`, `forge` and `runnable-worktrees` skills and
      the CLI reference) covers the new commands and the fork rule.

## Constraints

From the issue, all binding:

- The default for a fork PR is safe, and its code never becomes runnable silently.
- Review worktrees do not make an accidental push to the author's branch easy.
- They are managed through Codev, follow the state rules, and are never mistaken for builders.
- One dev process per Tower, at main's ports.
- The reviewer sees what is sent before it is sent.
- Forge access only through the forge concept scripts, with a typed contract.
- No new forge polling.
- Native Windows, macOS and Linux, through the platform layer.

From the system:

- State lives in `global.db`. The PR's state is read from the forge and never stored.
- Server and client packages do not import each other; both use only the shared types package.
- Every message goes through the inbox and the delivery gate. Nothing here writes to a terminal.
- Framework files change in both trees, and a shipped skill in all four of its copies.
- Git 2.31 or later is needed for what is used here. GitHub needs `gh`, GitLab `glab` and Gitea
  `tea` with its `api` command, signed in to an account that may comment on the PR.

Who can reach the new surfaces: the Tower routes accept the same callers as Tower's other routes that
change things. A caller with the local key can therefore post a review as the machine's forge account.
The preview is the extension's safeguard, not a permission check at the route.

Other commands that know about worktrees:

- `afx workspace remove` treats a review worktree that has something to lose (D6) as a reason to
  stop, and removes the workspace's `review_worktrees` rows with its other records.
- `afx workspace export` leaves `.reviews/` out of the archive and says so. They can be made again.
- `afx cleanup` and `afx hold` keep acting on builders only.

## Assumptions

- `origin` is the repository the PRs are opened against. The Pull Requests view assumes this already.
- `origin` serves a PR's head commit by SHA. GitHub does; a host that refuses gives the D4 error.
- A project's `postSpawn` can be run again safely. `afx setup` already relies on it.
- A builder's PR number is recorded by porch once its PR is opened.
- The GitLab and Gitea scripts can be tested here against recorded answers only. Until someone runs
  them against a live server, their headers say so, as the existing GitLab scripts do.

## Solution Approaches

### Approach 1: A review worktree of its own kind (recommended)

A separate folder, a separate table and separate commands, sharing the setup, dev and safe-removal
code that builders use.

- Pros: cannot appear in a builder roster, whoever writes the next reader of `.builders/`. Rules for
  trust, refresh and removal fit a human's checkout. No builder behaviour changes.
- Cons: a new table, path rule and command group.
- Complexity: medium. Risk: low for existing users.

### Approach 2: A builder row with no agent

Put the checkout in `.builders/` as a new builder type, and filter it out where needed.

- Pros: setup, dev and the row actions work almost unchanged.
- Cons: about twenty places list builders or that folder, and each needs the filter, including future
  ones. `afx cleanup` needs a branch and judges a builder's branch, not a detached checkout. The
  issue says they must not be mistaken for builders.
- Complexity: low at first, high over time. Risk: high.

### Approach 3: Extend `afx spawn --branch` with "no agent"

- Pros: reuses existing fetch and fork detection.
- Cons: it checks out the author's branch with a push target, adds a git remote for forks, asks no
  trust question, and uses GitHub's CLI directly. It also makes a builder, so it has Approach 2's
  problems.
- Complexity: medium. Risk: high.

`afx spawn --branch` stays as it is: it continues someone's branch with an agent. `afx pr checkout`
is for reading and running. Because a review worktree is detached, both can exist for one PR.

### Delivery to the author

Posting on the PR is the main route, since it works for any author and is the lasting record. Sending
the comment text by message was considered and rejected: the two copies would drift, and the text
would leave the forge's access control. Separate comments instead of one review were rejected: one
notification each, and a failure half way leaves part of the feedback posted.

## Open Questions

**Critical**: none.

**Important** (decided above; the gate is the place to change them):

1. *Forks: confirm, or refuse?* Confirm, per commit, before any checkout (D3). Refusing would be
   simpler, but it sends reviewers to check forks out by hand, with no warning at all.
2. *Commenting on a fork PR without checking it out.* Not included: comments need a review worktree,
   as the issue describes. The cost is that a reviewer who only wants to comment on a fork must
   first allow its code to run, or comment on the forge. Lenses on the read-only diff would remove
   that, and are the first thing to add next if reviewers need it.
3. *Automatic removal after a merge.* Not included (D6). It could delete a checkout someone is
   reading.

**Nice to know**:

4. Approving or requesting changes from the editor. Not asked for; the review contract leaves room.

**Order of work.** One PR, in three parts that each stand alone: runnable PRs; then lenses and queue;
then the two delivery routes. The architect can ask for an earlier PR after the first part.

## Test Scenarios

Functional:

1. Checkout, dev, refresh and remove on a same-repository PR, from the CLI and from the row.
2. A fork PR: cancel, confirm, flag with the right SHA, flag with the wrong SHA, no terminal.
3. A forge that omits `isCrossRepository`, and one that omits the head SHA.
4. Two checkouts of one PR at once; a checkout killed part way, then resumed, then removed.
5. `.reviews/pr-<id>` already present and unknown to Codev; a recorded directory deleted by hand.
6. `postSpawn` fails; setup is run again and succeeds.
7. Refresh with changes, with local commits, with a new commit that tracks an ignored file, and with
   dev running.
8. A PR that merges, one that closes, one that falls off the open list, and a forge outage.
9. Remove with each kind of thing to lose, with a process using the folder, and from inside it.
10. Dev swaps among main, a builder and a PR; the same PR number in two workspaces.
11. Comments: single line, range, whole file, a line the reviewer edited, an unsaved file.
12. Comment mapping over a refresh: lines shifted, changed, file renamed, file deleted.
13. Submit: all on lines; mixed; head moved, then each choice; queue changed while previewing; over a
    limit; lost answer then retry; two windows.
14. Owner lookup: local by branch, local by PR number, another workspace, another Tower, several,
    none, no grant, Tower offline, a fork with a branch named `builder/…`.
15. Message: delivered, held, waiting for an offline Tower, refused; review posted but message failed.
16. An older Tower with a newer extension.

Non-functional:

17. Security: PR-supplied hook, symbolic links at linked paths, queue file and Codev configuration.
18. Windows: checkout, links, setup, dev and removal with junctions, hard links and copies.
19. Forge call count with the view open and idle.
20. The pull request view, the lenses and the preview checked in a running editor.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A reviewer confirms a malicious fork out of habit | Medium | High | The PR number must be typed, the prompt lists the env files, and each commit is asked for again |
| A same-repository PR carries hostile code | Low | High | Same exposure as running the branch by hand; nothing runs without an explicit action; documented |
| Reviewer's work is lost on refresh or removal | Low | High | Refuse or ask, name everything, read again before removing, never overwrite ignored files |
| A review is posted twice | Low | Medium | Marker and key, one post per PR at a time, and the limits stated in D11 |
| Line anchors are rejected by the forge | Medium | Medium | Anchor only lines in the diff; everything else goes in the text; a failure keeps the queue |
| GitLab or Gitea scripts differ from a live server | Medium | Medium | Recorded-answer tests, an honest header, and a visible failure that keeps the queue |
| Always running setup makes refresh slow | Medium | Low | `--no-setup` |
| Another Tower names the wrong builder | Low | Low | Never selected by default; the message carries links only |
| A future reader of worktrees mistakes one for a builder | Low | Medium | Separate folder and table, and tests over every roster |
| Review worktrees fill the disk | Medium | Low | `afx pr list`, marked rows, `afx pr remove --finished` |

## References

- #2325 (this issue), #2008 (Pull Requests view and hidden refs), #689 (runnable worktrees),
  #1037 (comment queue and Submit Review), #789 (Forward to Builder lenses), #1562 (sent but
  unconfirmed comments), #1809 (no activation inside a builder worktree)
- Spec 609 (`afx spawn --branch`), Spec 1229 (PR state read from the forge), Spec 1313 (inbox first),
  Spec 1448 (cleanup rules), Spec 1647 (overview fetches), Spec 1658 (native Windows),
  Spec 1967 (cross-Tower messaging), Spec 2125 (cross-Tower reads)
