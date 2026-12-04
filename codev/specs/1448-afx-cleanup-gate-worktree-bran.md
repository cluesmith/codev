# Specification: afx cleanup removes finished worktrees for every protocol, and honours a hold

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

`afx cleanup` decides whether to remove a builder's worktree and branch by the builder's
**type**, not by whether the lane is finished. Bugfix and task builders are always removed; spir,
aspir, air, pir, experiment and every other builder are always kept, with a printed
`git worktree remove` / `git branch -d` to run by hand.

Two things are wrong with that.

1. **Finished lanes end in hand-run destructive git.** By the time an architect runs cleanup the
   PR is merged, so keeping the worktree buys nothing. Every finished non-bugfix lane then needs
   `git worktree remove --force` and `git branch -D`, which are the commands the project's own
   rules keep behind a human decision. On 2026-12-04 the owner asked eleven workspaces to clean up
   finished builders through `afx cleanup`. None could, and the owner had to give a second,
   fleet-wide approval for hand removal (issue thread, 2026-12-04).
2. **Removal is unguarded where it does happen.** Bugfix and task builders are removed with
   `git worktree remove --force` even when the worktree holds uncommitted work: the dirty check is
   informational only. And nothing anywhere knows when a finished worktree is still **in use**. On
   2026-08-15 the physical Stream Deck was running its plugin out of `.builders/pir-1463` through
   an OS symlink. That lane was merged, closed and clean. Only an architect who happened to run
   `readlink` stopped an instructed removal. A gate on completion alone would have removed it with
   full confidence.

Architects and the owner are affected in every workspace, including adopters' workspaces, where
nobody knows that a worktree can be load-bearing.

## Current State

`packages/codev/src/agent-farm/commands/cleanup.ts`, `cleanupBuilder()`:

- `isEphemeral = isBugfixMode || isTaskMode`. For those builders it kills the session, optionally
  copies files out (`--keep-ignored`, #1950), runs `git worktree remove --force`, `git branch -D`,
  and deletes the remote branch: always for task builders, and for bugfix builders only when a
  merged PR is found or `--force` is given.
- Every other builder: kills the session and prints the manual commands. The worktree and branch
  are kept.
- In both cases the builder's registry row is then removed and `[ok] Builder … cleaned up!` is
  printed. Removal failures are swallowed (`logger.warn`), so the success line also prints over a
  worktree that is still on disk (#1713, #1721).
- After deregistration the worktree is out of reach. `afx cleanup -p <id>` answers `Builder not
  found`. Many such worktrees sit on disk today with no registry row (#1545).
- `git worktree remove` without `--force` refuses every builder worktree, because spawn's own files
  (`.builder-prompt.txt`, `.builder-role.md`, `.builder-session-id`, `.builder-start.sh`,
  `.claude/hooks/…`) are untracked (#1721).
- Bugfix cleanup deletes the remote branch once the PR is merged. Porch's post-merge bookkeeping
  commits (`chore(porch): <id> PR #<n> merged`), which are on no other branch, go with it.
  Observed on `builder/air-2071`: two such commits exist only on the remote branch.
- `afx cleanup -i <n>` resolves builders differently from `-p <n>` and misses ones `-p` finds
  (#1445).

What already exists and is reused:

- **`codev check worktree <id|path>`** (Spec 1951, `packages/codev/src/commands/check/worktree.ts`)
  answers "would removing this worktree and local branch lose data". It classifies spawn's files
  as scaffold (`builder-scaffold.ts`, the rule `cleanup.ts` already shares), finds commits that
  are on neither the base nor the remote branch, reads the PR's state, and reports keep-list files
  and keep-list symlinks. Its verdict is `removable` / `removable-after-keeping` /
  `not-removable`, and a check that could not run counts against removal.
- **The keep list** (`cleanup.keepIgnored`, `keep-list.ts`, `keep-files.ts`). It copies untracked
  files and keep-list ignored files to `~/.agent-farm/kept/<workspace>/<builder-id>/`,
  checksum-verified, and refuses if that folder exists.
- **`afx whoami`** resolves the caller's identity: builder, architect, Site Manager, or none.

## Desired State

### The rule (decided by the owner; restated from Constraints)

`afx cleanup` removes a builder's worktree and local branch, for **every** protocol, only when all
four parts hold. Otherwise it keeps them and names each reason.

1. **The builder's PR is merged.**
2. **Nothing in the worktree would be lost.** That means no uncommitted work apart from spawn's
   files, every commit on the remote, and the keep-list files copied out first.
3. **Nothing uses the worktree.** No process is running from it, and no integration path listed in
   the project's settings resolves into it.
4. **No hold is set on it.**

### What cleanup does

Cleanup runs in two stages. **Evaluation** is read-only. **Action** runs only if evaluation passes.

**Evaluation** judges all four parts and collects every failing reason, not just the first. If any
part fails (and `--force` does not waive it), cleanup prints:

```
Kept .builders/air-2071 (builder-air-2071). Nothing was changed.
  - PR not merged: #2079 is OPEN
  - 3 uncommitted files: src/a.ts, src/b.ts, notes.md
  - process 4121 running from it: node dist/server.js
  - hold set by architect:streamdeck at 2026-12-04T18:00:00Z: Elgato sideload target
```

It then exits 1. The builder's session, registry row, worktree, local and remote branches, porch
state and mailbox are all left exactly as they were. This is a change from today, where a kept
non-bugfix worktree still loses its session and registry row. Keeping the row means a re-run, or
`afx status`, still reaches the builder.

**Action** runs in this order. Each step is checked before the next one starts. Every git
invocation passes its arguments as an argv array, never through a shell string. This matters
because a hold's reason and a branch name are user text.

1. **Settle the kept folder** (see "The kept folder" below). If a kept folder for this builder
   exists and is not this worktree's own earlier copy, cleanup stops before touching anything.
2. **Stop the builder's own session:** its recorded terminal, plus any orphaned shellper in the
   worktree (today's #389 behaviour; see Part 3 below). Wait for those processes to exit, with a
   time limit. Processes still alive at the limit make the re-check in step 3 fail.
3. **Re-check, as close to removal as possible.** Read the hold again, the processes running from
   the worktree, the uncommitted files and the branch tip. If anything changed since evaluation
   (a new file, a new commit, a new process, a hold), cleanup stops. The session is already
   stopped, but the row, worktree and branches remain. It names the change and exits 1.
4. **Copy the keep-list files out**, checksum-verified (#1950's copy). This now happens on every
   removal. A failed copy stops cleanup with nothing removed.
5. **Delete spawn's files.** These are exactly the paths classified as scaffold. A link is
   unlinked, never followed.
6. **Remove the worktree without `--force`.** Ignored files (`node_modules/`, build output) do not
   block this; verified in a scratch repository that a worktree holding only ignored files is
   removed by plain `git worktree remove`. On POSIX, git refuses an untracked file, a modified
   file or a lock, and that refusal is the final guard after step 3. On Windows the existing
   link-safe directory removal runs instead, and step 3 is the last check before it.
7. **Delete the local branch**, but only if its tip is still the commit the rule judged.
8. **Verify the post-conditions:** the worktree path is gone, git no longer lists it, and the local
   branch is gone. If any fails, cleanup prints what remains, keeps the row and exits 2.
9. **Apply the remote-branch rule** (below).
10. **Finish:** dismiss held mail and remove the registry row (as today), call porch-state cleanup
    unchanged (see the note below), prune, refresh Tower's overview, and only then print the
    success line. The line names what was done to each artifact, for example:
    `Removed .builders/air-2071: worktree removed, local branch deleted, remote branch kept (2 commits made after PR #2079 merged); kept 1 keep-list file and 5 spawn files in ~/.agent-farm/kept/codev/builder-air-2071`.

The row is removed (step 10) only after step 8 has verified that the worktree and local branch
are gone. A cleanup that fails partway therefore always leaves the builder reachable for a re-run,
and the re-run resumes (see "Resuming" below) (#1713, #1721).

**What the re-check guarantees, and what it does not.** Step 3 catches anything that changed
between evaluation and step 3. On POSIX, git's own refusal in step 6 also catches an untracked or
modified file, or a hold, that appears after step 3. Some gaps remain uncaught: a process started
after step 3, and on Windows a file or hold that appears after step 3. Cleanup takes no lock that
keeps other actors out of the worktree. A worktree whose builder session cleanup has just stopped,
and which nothing else references, is not expected to change in that window. This residual is
recorded under Risks.

**The kept folder.** It is `~/.agent-farm/kept/<workspace>/<builder-id>/`, as today. When cleanup
copies into it, it also writes a record file beside the folder, at
`~/.agent-farm/kept/<workspace>/<builder-id>.kept.json`. The record holds the worktree path, the
branch, the branch tip and the time. Because it sits outside the folder, it cannot collide with a
copied file. On a later run:

- No folder: copy as normal.
- The folder exists and its record names this worktree path and this branch tip: this is the
  run's own earlier copy. Copy again into it, overwriting, checksum-verified.
- Anything else (no record, or a record for another worktree or tip): stop with
  `kept folder already exists: <path> (not from this worktree)`. Nothing is changed.

What is copied: the keep-list files from Part 2's `ignored` check (ignored files matching
`cleanup.keepIgnored`, minus dependency and build output, minus spawn's links), plus spawn's
**regular** scaffold files (`.builder-prompt.txt`, `.builder-role.md` and the rest). Those are
kept because they record what the builder was told. Links are never copied. The success line
counts the two groups separately, so its keep-list count matches what `codev check worktree`
reports.

**Resuming.** When a re-run finds that part of a previous run already happened:

- **The worktree is gone** (the path does not exist and `git worktree list` does not list it, or
  lists it only as prunable and not locked). Parts 3 and 4 have nothing to judge. Cleanup prunes,
  then judges the remaining **local branch**, if there is one, by parts 1 and 2's commits
  condition, run against the branch tip (`--force` waives part 1 here too). It deletes the
  branch when the condition holds. If the condition fails, it keeps the branch and the row,
  names the reason and exits 1. Once no local branch remains, it applies the remote-branch rule,
  removes the row and exits 0. This also serves rows whose worktree was removed by hand.
- **A git entry is still listed as locked for a missing path.** That is still a hold. Cleanup
  keeps the row and branch and names the hold.
- **The kept folder already holds this worktree's earlier copy.** Covered above.

**Porch state.** Today's `cleanupPorchState(builder.id, …)` matches directories named
`<builder-id>-*`, but porch directories are `<N>-<slug>`, so the call does nothing for current
builder ids. This spec keeps the call exactly as it is and makes no claim that porch state is
cleaned. Changing it would start deleting files in the main checkout, which is out of scope.

### Part 1: the PR is merged

The PR is found and read through the forge, using the shared `codev check worktree` code (an
exact head-branch match). The part fails, with its reason, when:

- there is no PR (`no PR found for <branch>`);
- the PR is open (`#N is OPEN`);
- the PR was closed without merging (`#N closed without merging`);
- the PR's state cannot be read (`PR state could not be read: <why>`). This covers the forge
  being unreachable or unauthenticated. The part fails closed.

`--force` waives part 1 and nothing else. It is the way to remove an abandoned lane or a
task/worktree builder that never had a PR, and part 2 still guarantees that nothing is lost.

### Part 2: nothing would be lost

Part 2 uses the **same code** as `codev check worktree`, not a second copy of the rule. The
data-checks evaluation is factored out of `buildWorktreeReport` and called by both commands.
Mapping:

| `codev check worktree` result | Part 2 |
|---|---|
| `removable` | holds |
| `removable-after-keeping` | holds; the keep-list files are copied in action step 4 |
| `not-removable` | fails; each reason from the report is printed (uncommitted files, commits on no remote branch, keep-list symlinks, a data check that could not run) |

`codev check worktree`'s `check.skip` setting **does not apply** to cleanup's evaluation. A
skipped check cannot vouch for data, so cleanup always runs `uncommitted`, `commits` and
`ignored`, and reads the PR whenever part 1 is not waived. This rule is enforced by the shared
evaluation taking an explicit "no skips" argument from cleanup.

Requirements carried over from `codev check worktree`:

- The target must be a registered, non-main git worktree on a branch (not a detached HEAD).
- Git must be 2.29 or later for the commits check.
- When the remote cannot be read, `commits` cannot run and part 2 fails closed.

**A repository with no `origin` remote.** Part 2 requires "every commit on the remote", so
there is nothing to verify it against. Cleanup keeps the worktree with
`no origin remote: cannot verify that commits are saved`. This is a deliberate fail-fast and a
change for local-only repositories, where bugfix and task cleanup used to remove anyway. The
remaining paths there are `--keep-worktree` and a human's hand removal after checking. No
fallback rule is invented for that case.

**Initialized submodules.** Git refuses non-force removal of a worktree that contains an
initialized submodule, and this spec does not reintroduce `--force`. So an initialized
submodule in the worktree is a part 2 reason, `initialized submodule <path>: remove by hand
after checking`, reported at evaluation rather than as a late git failure. This repository has
no submodules.

### Part 3: nothing uses the worktree

**Processes.** A process blocks removal when its working directory is the worktree or inside it,
or when its command line names the worktree's path or a path inside it (matched at a path
boundary, so `.builders/air-17` does not match `.builders/air-1709`). Each blocker is named by pid
and command. When the process is a Codev terminal (an `afx dev` server or a shell opened in the
worktree), the message says so: `afx dev server running from it (terminal <id>); stop it with afx dev --stop`.

These are **not** blockers, because cleanup stops them itself in action step 2:

- the builder's own session, meaning the terminal recorded for this builder and its process tree;
- shellpers whose working directory is the worktree and which no live Codev terminal of another
  kind owns (orphans from a crashed or restarted session, which cleanup kills today under #389).

Cleanup refuses outright when its own working directory is inside the target worktree
(`run afx cleanup from the main workspace root`).

Platform limits:

| Platform | Working directory | Command line |
|---|---|---|
| macOS, Linux | read for every process the user can read | yes |
| Windows | only for Codev-recorded terminals: Windows does not expose another process's working directory without native code | yes |

This is **new capability**. The existing process census (`lib/platform/processes.ts`) carries
pid, ppid, rss and command line but no working directory, and on POSIX it resolves `[]` when
`ps` fails. That reads as "no processes", which is fail-open. Part 3 must not use that
behaviour. It needs:

- **a working-directory source per platform.** On Linux, each process's `/proc/<pid>/cwd`. On
  macOS, one `lsof` call that lists only working-directory entries (`-d cwd`) for every process.
  A recursive scan of the worktree (`lsof +D`) is not used, because it walks `node_modules`.
- **a read that tells "could not read" apart from "nothing found".** Processes the user cannot
  inspect (other users') are skipped and do not count as a failure. A failed or timed-out read
  of the table itself is a failure.
- **a time limit.** A table read that exceeds 15 seconds fails part 3 closed
  (`process check could not run: timed out after 15s`), and the worktree is kept. A slow
  machine then refuses rather than guessing. This trade-off is listed under Risks.

If the process table cannot be read, part 3 fails closed (`process check could not run: <why>`).
Processes of other users that cannot be read are out of reach, as are editor windows and file
watchers, which hold no working directory in the worktree. That is the "undiscoverable
remainder" the hold exists for.

**Integration paths.** A new setting, `cleanup.integrationPaths`, lists machine paths to probe,
each absolute or starting with `~/`. It is read through the existing config loader, so
`.codev/config.json` or `.codev/config.local.json` can set it. Cleanup resolves each path through
every symlink. If the result is the worktree or a path inside it, part 3 fails:
`integration path ~/Library/…/com.cluesmith.codev.sdPlugin resolves into it`. A dangling link
whose target text points into the worktree also blocks. A path that does not exist is not a
blocker. Any other error reading a path fails closed (`integration path <p> could not be read: <why>`).
An invalid setting (not an array of non-empty strings, or a relative path) fails part 3 and names
the key and the file that set it.

Example for this repository's Stream Deck lane, in `.codev/config.json`:

```json
{ "cleanup": { "integrationPaths": ["~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.cluesmith.codev.sdPlugin"] } }
```

`--force` never waives part 3.

### Part 4: the hold

A **hold** is a recorded "this worktree is in use". It is stored as a **git worktree lock**, so the
record sits in git's own administrative directory for the worktree, not in the working tree. A
builder's `git clean` or `git stash -u` cannot remove it. `git worktree list` already shows it as
`locked`. And git itself refuses `git worktree remove --force` on a locked worktree (only
`-f -f` overrides), so the hold also guards against hand removal and against older Codev versions
on POSIX.

The lock reason is a single-line JSON object:

```json
{"codevHold":1,"by":"architect:streamdeck","at":"2026-12-04T18:00:00Z","reason":"Elgato sideload target"}
```

- `by`: who set the hold, spelled `architect:<name>` (the name `afx whoami` resolves) or `human`
  when no agent identity resolves (the owner in a plain terminal). The workspace is not part of
  it: a hold belongs to one workspace's worktree, so the name is enough. A workspace rename or an
  unavailable address (`addressUnavailable` in whoami) therefore never changes the spelling, and
  never locks a setter out of their own hold.
- `at`: ISO-8601 UTC time of setting.
- `reason`: required. 1 to 200 characters, one line, no control characters. It is validated on
  input because it is printed in `afx status`. Quotes, `$` and backticks are allowed. The reason
  reaches git only as one argv element (`git worktree lock --reason <json> <path>`), never through
  a shell.

A lock whose reason is not this shape (set with plain `git worktree lock`, or empty) is a
**foreign hold**. It blocks cleanup the same way, and is shown as `locked outside Codev: <reason>`.

**Commands** (new, in `afx`):

| Command | Effect |
|---|---|
| `afx hold <target> --reason "<text>"` | Sets a hold. Refuses if one is already set, naming it. To change the reason, unhold and hold again. |
| `afx unhold <target>` | Lifts a hold if the caller is its setter (same `by`). Otherwise refuses and names the setter, unless `--a-human-explicitly-approved-this` is given. A foreign hold always needs that flag. |

`<target>` resolves exactly as cleanup's `-p` does (below), including worktrees with no registry
row. A target with no worktree (a `shell` builder) is refused:
`<id> has no worktree to hold`. A hold can be set at any time after spawn, on a running or
deregistered builder, by an architect or the owner. The ruling gives the hold to those two
alone, so a **builder** caller (whoami type `builder`) and the **Site Manager** are refused for
both commands. `afx unhold` compares the caller's `by` spelling with the hold's, as an exact
string. Like every afx command, both run from the main workspace root.

**Architects in other workspaces.** afx resolves its workspace from where it is run, so an
architect in another workspace has no path to this workspace's worktrees. Inside the workspace,
another architect's hold is lifted only on a human's explicit decision, which is the flag above.
That is the repository's existing convention for human-gated acts.

**Visibility.** `afx status` gets a `Holds:` section, listed whenever at least one worktree under
`.builders/` is locked, whether or not it has a registry row:

```
Holds:
  .builders/pir-1463  by architect:streamdeck  since 2026-12-04 18:00Z  Elgato sideload target
  .builders/air-1709  locked outside Codev: kept for bisect
```

`afx status --json` gains `holds: [{ worktree, builderId|null, by|null, at|null, reason, foreign }]`,
plus `holdsError: string|null`. The owner filters (`--mine` etc.) do not hide holds, because a
hold matters to whoever might remove the worktree. Holds are read with one
`git worktree list --porcelain` call in the main checkout, which is local and needs no network.
If that read fails, the text output says `Holds: could not be read: <why>`, and the JSON sets
`holds: null` and `holdsError`. So a missing `Holds:` section always means there are no holds,
never that the read failed.

`--force` never waives part 4.

### The remote branch

Cleanup deletes `origin/<branch>` only when **both** hold:

- part 1 holds without `--force`, meaning the PR is merged; and
- the live tip of `origin/<branch>` is on the PR's base branch, or is the PR's **merge-time
  head**. In either case nothing on the branch exists only there.

The **merge-time head** is the commit the PR pointed to when it was merged, never the branch's
current tip. It is established in this order:

1. If the merge commit has a second parent, that parent is the merge-time head. This is
   forge-independent and checked with git.
2. Otherwise (a squash or rebase merge), the forge's reported head for the merged PR. On GitHub
   that is `headRefOid`, verified to stay frozen at merge: PR #2079's `headRefOid` is `2e005f6`
   while `origin/builder/air-2071` has since moved on to `d40de28`.
3. If neither can be established, or the forge's reported head cannot be shown to be merge-time
   (a forge other than GitHub with no merge commit parent to check against), the remote branch
   is **kept** with `remote branch kept: cannot tell the merge-time head from the live tip`.

Otherwise it keeps the remote branch and says why. Two typical reasons are
`remote branch kept: 2 commits made after PR #2079 merged (d40de28 chore(porch): 2071 PR #2079 merged, …)`
and `remote branch kept: PR not merged (--force)`. If the remote or forge cannot be read, the
remote branch is kept and the reason is printed. A kept remote branch does not make cleanup fail:
the local removal has already passed the rule.

This answers the owner's question about porch's post-merge commits: **they are kept, on the remote
branch itself, because cleanup never deletes the only copy of a commit.** For spir, aspir, air
and pir lanes nothing changes, since their remote branches are never deleted today. For bugfix
and task lanes the remote branch now survives whenever porch wrote bookkeeping after the merge.
Whether those commits should reach the base branch at all is porch's design question (#1446) and
is out of scope here.

### Selecting the target, including worktrees already left behind

`-p <id>`, `-i <issue>` and `-t <task>` resolve through **one** chain:

1. a registry row, by id, by tail match, and for `-i` by issue (the shared `builder-lookup`
   semantics, which also fixes #1445);
2. failing that, a **registered git worktree** under `<workspace>/.builders/`, where either the
   directory name equals the argument, or exactly one directory name matches
   `<protocol>-<id>[-<slug>]` for the given id (for `-i`, `bugfix-<issue>`). More than one match
   refuses and lists them.

**The branch always comes from git.** For a worktree that exists, cleanup judges and deletes the
branch `git worktree list` reports as checked out in it. The registry row's `branch` field is
never used. (Tower's fallback in `builder-lookup` can rebuild a row with an empty branch.) For an
already-gone worktree, the row's branch is used only if a local branch of that name exists. An
empty or missing branch means there is no branch to judge.

A worktree found through step 2 is a **left-behind worktree** with no registry row. The same
four-part rule applies. There is no recorded session to stop (orphaned shellpers in it are stopped
as in Part 3), and no row is removed. A directory under
`.builders/` that git does not list as a worktree is refused (`not a git worktree; afx cleanup
removes only worktrees`) and never deleted.

### Other flags

- `--keep-worktree` (new): stops the builder's session, dismisses held mail, removes the registry
  row and cleans porch artifacts. It does **not** evaluate the rule and never touches the worktree
  or any branch. The worktree becomes left-behind and stays reachable through the selector
  fallback. This is today's non-bugfix behaviour, now chosen explicitly. Its main use is a held
  worktree whose builder is finished. `--force` has no effect with it, because nothing is
  evaluated.
- `--keep-ignored`: still accepted. Copying the keep list is now the default, so the flag only
  prints `keep-list files are always kept now; --keep-ignored is no longer needed`.
- `--force`: waives part 1 only. It never waives part 2, a running process, an integration path
  or a hold. It no longer deletes a remote branch of an unmerged PR. It skips the PR lookup, so it
  works when the forge is unreachable.
- `-p`/`-i`/`-t` remain mutually exclusive. `shell` builders (no worktree) keep today's behaviour:
  stop the terminal and remove the row.

### Exit codes

The codes follow `codev check`'s convention, so a script or a future sweep can tell a working
refusal from a failure:

- `0`: done. The worktree and local branch were removed and verified gone, or the builder was a
  `shell`, or `--keep-worktree` ran, or a resume finished.
- `1`: **kept by the rule.** Evaluation, the re-check, or the resume's branch judgement kept it,
  and each reason is printed. Nothing was removed, though in the re-check case the session was
  stopped.
- `2`: **the command failed.** Bad arguments, a target that cannot be resolved, a refused
  working directory, invalid configuration that prevents evaluation (as opposed to an
  integration-path setting, which is a part 3 reason), or a removal step or post-condition that
  failed after action began. What remains is printed.

### Documentation (both trees)

- **Architect role doc** (`codev/roles/architect.md` and `codev-skeleton/roles/architect.md`,
  which are byte-identical today and stay so), "Closing the loop":
  - what `afx cleanup` now does, and that a kept worktree is a signal to read, not work around;
  - **the pre-removal check**: before any removal that does not go through `afx cleanup`, verify
    that nothing references the worktree (an OS symlink or sideload, a running `afx dev`, an
    editor window or terminal opened in it) and state what was checked;
  - **the hold**: set `afx hold <id> --reason …` the moment a worktree becomes load-bearing, even
    after its lane is finished. Lift your own hold with `afx unhold`; lift another architect's only
    on a human's word. Name `cleanup.integrationPaths` for paths that are known in advance.
  - The line that today recommends `afx cleanup --keep-ignored` as the remedy for
    `REMOVABLE AFTER KEEPING` (line 109 in both copies) is rewritten: cleanup now keeps those
    files itself.
- The `afx` skill, in all four copies (`.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
  `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`),
  and the agent-farm command references
  (`codev/resources/commands/agent-farm.md` and its skeleton twin) describe the new rule,
  `afx hold`/`afx unhold`, `--keep-worktree`, `--force`'s narrower meaning and
  `cleanup.integrationPaths`. Any other `afx cleanup` mention that states the old type-based
  behaviour is corrected in both trees.

## Success Criteria

- [ ] For each builder type that has a worktree (`spec`/spir, aspir, air, pir, bugfix, task,
      protocol/experiment, worktree), a finished builder (PR merged, clean apart from spawn's
      files, every commit on the remote, no process, no hold) is removed by one `afx cleanup`
      with no `--force`: the worktree directory is gone, `git worktree list` does not show it, the
      local branch is gone, the registry row is gone, the keep-list files are in the kept folder,
      and the exit code is 0.
- [ ] The removal uses no `git worktree remove --force` on POSIX. Spawn's files are deleted by
      cleanup, and git's non-force removal succeeds.
- [ ] Each of these keeps the worktree, prints its reason by name, exits 1, and changes nothing
      (session alive, row present, worktree, local branch and remote branch untouched, no kept
      folder created): PR open; PR closed unmerged; no PR; PR state unreadable; an uncommitted
      non-scaffold file; a commit on no remote branch; a keep-list symlink; a process with its
      working directory in the worktree; an `afx dev` server in the worktree; an integration
      path resolving into it; a Codev hold; a foreign `git worktree lock`; a kept folder that is
      not this worktree's own earlier copy; no `origin` remote; an initialized submodule; a
      process table that cannot be read or times out.
- [ ] With several failing parts, every reason is printed, not only the first.
- [ ] `--force` removes a builder whose PR is unmerged or missing when parts 2–4 hold, and keeps
      its remote branch. `--force` does not remove a held worktree, one with a running process,
      or one with uncommitted work.
- [ ] `afx hold <id> --reason r` sets a lock visible in `git worktree list`. `afx status` and
      `afx status --json` show it, with setter, time and reason, for both a registered builder
      and a left-behind worktree. `afx cleanup` then keeps the worktree, naming the hold. After
      `afx unhold <id>` by the setter, the same `afx cleanup` removes it.
- [ ] `afx unhold` by a different identity is refused, naming the setter. With
      `--a-human-explicitly-approved-this` it succeeds. A builder caller and the Site Manager are
      refused for both `afx hold` and `afx unhold`, and so is a target with no worktree. A
      reason that is empty, multi-line, has control characters or exceeds 200 characters is
      refused. A reason containing quotes, `$(…)` and backticks is stored and shown verbatim,
      and nothing in it is executed.
- [ ] `afx status` shows `Holds: could not be read: <why>` (JSON: `holds: null`, `holdsError`)
      when the worktree list cannot be read.
- [ ] A left-behind worktree (no registry row) is reached by `afx cleanup -p <dir-name>` and by
      `-p <id>`, and is removed under the same rule. A plain directory under `.builders/` that is
      not a git worktree is refused and left on disk.
- [ ] `afx cleanup -i <n>` finds every bugfix builder `afx cleanup -p <n>` finds (#1445).
- [ ] Remote branch: deleted when the PR is merged and the live tip is on the base or is the
      merge-time head. Kept, with the reason, when it carries commits made after the merge
      (including when a forge-reported head equals the live tip but the merge commit's second
      parent does not), when `--force` waived part 1, when the merge-time head cannot be
      established, or when it cannot be read.
- [ ] A change between evaluation and the re-check (a file written, a commit made, a hold set or
      a process started, simulated in tests) stops cleanup before removal, with the row kept and
      exit 1.
- [ ] A removal step that fails after action began (simulated) leaves the registry row, prints
      what remains, and exits 2. The success line never prints over a worktree still on disk
      (#1713, #1721).
- [ ] Resume: after a run that copied the keep-list files and then failed, a re-run reuses its own
      kept folder and completes. When the worktree is already gone but the row and branch remain,
      a re-run judges and deletes the branch, removes the row and exits 0. With the branch holding
      a commit on no remote branch, it keeps branch and row and exits 1. A row whose worktree was
      removed by hand and which has no branch is removed with exit 0.
- [ ] `--keep-worktree` stops the session and removes the row, leaving the worktree and branches
      untouched. The worktree is then reachable through the left-behind fallback.
- [ ] `codev check worktree` output and exit codes are unchanged by the refactor that shares its
      data checks (its existing tests pass unmodified).
- [ ] Architect role doc (both trees, still byte-identical), `afx` skills and command references
      describe the rule, the hold and the pre-removal check.
- [ ] All tests run against scratch git repositories and scratch agent-farm state. No test reads
      or writes the real `.builders/`, the real `~/.agent-farm/global.db`, or the real kept folder.

## Constraints

### Baked decisions (the owner's ruling on #1448, 2026-12-04, verbatim)

> `afx cleanup` removes a builder's worktree and its local branch, for every protocol, only when all four hold. Otherwise it keeps them and names the reason.
>
> 1. **The builder's PR is merged.**
> 2. **Nothing in the worktree would be lost:** no uncommitted work apart from the files spawn itself wrote (`.builder-prompt.txt`, `.builder-role.md`, `.builder-session-id`, `.builder-start.sh`, `.claude/hooks/`), every commit on the remote, and the keep-list files copied out first, as `--keep-ignored` does today for bug-fix builders.
> 3. **Nothing uses the worktree:** no process running from it, and no path the project's settings list as an integration point resolves into it.
> 4. **No hold is set on it.**
>
> **The hold** is a recorded "this worktree is in use": settable at any time after spawn, by an architect or the owner, with a reason; shown in `afx status`; it blocks cleanup until lifted. The hold and the completion rule ship together, not one without the other.
>
> **When cleanup keeps a worktree it says why**, by name: "PR not merged", "3 uncommitted files", "process 1234 running from it", "hold set by architect:main: <reason>". Not "worktree preserved".

### Other constraints

- **One data rule.** Part 2 reuses `codev check worktree`'s evaluation. No second copy.
- **Hold and rule ship in one PR.** The hold is not deferred.
- **Never touch what Codev did not create.** Cleanup deletes only spawn's scaffold (by the shared
  classifier), the worktree git lists, that worktree's branch, and the remote branch under the
  rule above. It never removes a plain directory, never follows a link out of the worktree, and
  never modifies a lock it did not set, except through `afx unhold` with the human flag.
- **Fail closed.** Every read that cannot be completed (forge, remote, process table,
  integration path, config) keeps the worktree and names the cause.
- **Mirror in both trees** (`codev/` and `codev-skeleton/`) for role docs, skills and command
  references.
- **Testing isolation (architect instruction).** Tests use scratch repositories and scratch
  agent-farm state only. Nothing runs against this workspace's `.builders/` or registry, and no
  load is started.
- **Platforms:** macOS, Linux and native Windows (with the process limit stated above). A PR
  touching process detection and worktree removal dispatches the on-demand Windows workflow.

## Assumptions

- Builders' PRs are found by exact head-branch match through the forge's `pr-search` and
  `pr-view` concepts, as `codev check worktree` does today.
- Spawn does not lock worktrees, so any lock found is a hold (Codev or foreign). Verified: no code
  in the repository calls `git worktree lock`.
- `afx whoami`'s identity is the setter identity for holds. The `--a-human-explicitly-approved-this`
  flag is an honour-system signal, as everywhere else in Codev. It is not authentication.
- Git 2.29+ is available wherever `codev check worktree`'s commits check is expected to run. On
  older git, part 2 fails closed.

## Solution Approaches

### Where the hold lives

**A. git worktree lock (recommended).** Stored in git's admin directory. Survives `git clean` and
`git stash` in the worktree. Honoured by git itself (`remove --force` refuses, and `prune` skips
it), so it also protects against hand removal and older Codev on POSIX. Visible in
`git worktree list`. Needs no schema migration, and it disappears with the worktree, so a hold can
never go stale. Cost: the setter, time and reason have to be encoded in the lock's free-text
reason, and locks set outside Codev must be handled (as foreign holds).

**B. A row in `global.db`.** Easy to query and renders in Tower UIs. But it fails open if the
database is reset, needs a migration, can outlive the worktree, and nothing outside Codev
(including git and hand removal) honours it.

**C. A marker file in the worktree (`.builder-hold`).** Visible on disk, no migration. But a
builder's `git clean` or `git stash -u` removes it silently (fails open), and git does not honour
it.

A is chosen: it is the only option that fails closed against every removal path, including the
manual one that caused this issue.

### What happens to a kept builder

**A. Change nothing (recommended).** Evaluation is read-only, so a refusal leaves the session and
row alive. The architect can message the builder to commit or push, and re-run. This matches
#1713/#1545's expectation that a cleanup which does not finish leaves the builder registered.
`--keep-worktree` covers the deliberate "end the session, keep the folder" case.

**B. Stop the session and deregister, keep the folder (today's non-bugfix behaviour).** This
manufactures left-behind worktrees and kills a builder that could have fixed the problem.

### The remote branch

**A. Keep it whenever it holds a commit found nowhere else (recommended).** Never loses a commit
and needs nothing new. Spir/air/pir lanes are unchanged. Bugfix and task lanes now keep their
remote branch when porch committed after the merge.

**B. Archive those commits (a tag or custom ref), then delete the branch.** This needs a new
namespace, push permissions and forge behaviour that varies, and it clutters tags. It does not
remove the remote clutter; it only moves it.

**C. Delete as bugfix cleanup does today.** Rejected: it destroys the only copy of porch's
post-merge commits, contrary to part 2's principle.

### Sharing the data rule

**A. Factor the data checks out of `buildWorktreeReport` into a function that both
`codev check worktree` and `afx cleanup` call (recommended).** One rule, and the existing
report's output is unchanged.

**B. Shell out to `codev check worktree --json` from cleanup.** One rule too, but it adds a
process boundary, a JSON contract to keep stable, and a second config load. It also cannot
express "ignore `check.skip`".

## Open Questions

**Critical:** none. The ruling settled the rule and the hold. This spec settles the list the
ruling left open, as follows:

- one data rule (shared evaluation);
- the remote branch (kept whenever it holds a commit found nowhere else);
- spawn's files (cleanup deletes them, with no `--force`);
- left-behind worktrees (selector fallback, same rule);
- `--force` (part 1 only);
- other architects (lift with the human flag; other workspaces have no path);
- the role doc (pre-removal check and hold, both trees).

**Important (owner may want to adjust at the gate):**

1. Bugfix and task lanes will now usually keep their remote branch, because porch writes
   post-merge commits to it. If the owner prefers those commits discarded for bugfix lanes, that
   is a one-line exception, but it reverses part 2's "never the only copy" principle.
2. `--keep-worktree` is new surface, added so a held or deliberately kept worktree's builder can
   still be stopped and deregistered. It could be dropped if the owner prefers a refused cleanup
   to leave the builder running until the hold lifts.

**Nice-to-know:**

- A sweep mode (`afx cleanup --all-finished`) for workspaces with many left-behind worktrees. Not
  included: one command per worktree satisfies "a supported way", and a sweep that removes many
  worktrees at once deserves its own review.
- Showing holds in the VS Code sidebar and the dashboard. The ruling asks for `afx status` only.

## Test Scenarios

All scenarios run in a scratch git repository with a scratch bare `origin`, scratch agent-farm
state (a temporary `global.db`), and a stubbed forge. The process table and the integration-path
resolver are injectable, so "a process in the worktree" needs no real long-lived process.

**Happy paths, per builder type** (spir/`spec`, aspir, air, pir, bugfix, task, protocol, worktree):
merged PR, scaffold present (including `.claude/hooks/` and spawn's links), one ignored keep-list
file, an ignored `node_modules/` → removed; keep-list file in the kept folder; `node_modules`
not kept; spawn's links unlinked, and their targets in the main checkout are untouched; non-force
removal used; local branch gone; row gone; exit 0.

**Each blocker alone**: open PR; closed PR; no PR; forge error; an untracked source file; a
modified tracked file; a local commit not pushed; a keep-list symlink; `origin` unreachable; a
process whose working directory is a subdirectory of the worktree; a process whose command line
names a file in it; a recorded `afx dev` terminal; an integration path symlinked into the
worktree; a dangling integration symlink into it; an unreadable integration path; an invalid
`cleanup.integrationPaths`; a Codev hold; a foreign lock; a kept folder with no record or another
worktree's record; no `origin` remote; an initialized submodule; a process table read that fails;
a process table read that times out. Each case asserts the reason text, exit 1, and that the
session-stop call, row, worktree, branches and kept folder are untouched.

**Combinations**: three blockers, so three reasons are printed. `--force` with an open PR and
clean data → removed, remote branch kept. `--force` with a hold → kept. `--force` with dirty data
→ kept.

**Session**: the builder's own terminal and an orphan shellper with the worktree as cwd are not
blockers and are stopped. A shellper owned by a live dev terminal is a blocker.

**Races**: a file written, a commit made, a hold set, or a process started between evaluation and
the re-check → stopped at the re-check, row kept, exit 1. A file written or a hold set after the
re-check (the re-check bypassed in a test) → git's non-force removal refuses (POSIX), and cleanup
exits 2 without the success line, with the row kept.

**Partial failure and resume**: worktree removal fails (simulated) → row kept, remaining artifacts
named, exit 2; a re-run reuses the kept folder (its record matches) and completes. Local branch
deletion fails → row kept, exit 2; a re-run takes the already-gone-worktree path and completes. A
row whose worktree was removed by hand: with a pushed branch → branch deleted, row removed, exit 0;
with an unpushed commit → branch and row kept, exit 1; with no branch → row removed, exit 0. A
missing path still listed as locked → kept as a hold.

**Remote branch**: merge-commit merge with no extra commits → deleted. Merge-commit merge with
porch's post-merge commit → kept, and the reason names the commit. Squash merge on a stubbed
GitHub forge whose head equals the live tip → deleted. Squash merge where the forge reports the
live tip as the head but a later commit exists (a forge that tracks the live ref, simulated) →
kept. Merge-time head not establishable → kept. Remote unreadable → kept, reason printed.

**Argv safety**: a hold reason and a branch name containing quotes, `$(…)` and backticks pass
through unchanged, and nothing in them is executed.

**Left-behind worktrees**: no row, finished → removed by `-p <dir>` and `-p <id>`. Two directories
match an id → refused with both listed. A plain directory → refused, still on disk. Detached HEAD
→ refused.

**Hold commands**: set, set again (refused), unhold by the setter, unhold by another architect
(refused, then allowed with the flag), unhold of a foreign lock (needs the flag), builder caller
refused, reason validation, hold on a left-behind worktree, `afx status` text and JSON with and
without an owner filter.

**Selectors**: `-i <n>` and `-p <n>` resolve the same bugfix builder (#1445).

**Regression**: `codev check worktree`'s existing test suite passes unchanged. The existing cleanup
tests (`cleanup-task-builders`, `cleanup-preserve-status`, `cleanup-shellper-kill`) are updated
only where they asserted the old type-based behaviour.

**Windows** (on-demand workflow): removal of a finished worktree with spawn's junctions/links
present; command-line process detection; a held worktree is kept.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A load-bearing worktree nobody declared is removed (a reference that is neither a process cwd, a command line, nor a listed integration path) | Medium | High | The hold, the integration-path setting, and the role doc's pre-removal check. The residual is stated plainly in the role doc. |
| Refusals become frequent (forge flaky, `origin` slow) and architects reach for hand removal again | Medium | Medium | Every refusal names its cause. `--force` covers an unreadable PR. Nothing is changed on refusal, so re-running is safe. |
| A cross-platform gap in process detection (Windows cwd) lets a removal through | Medium | Medium | Command-line matching plus Codev-recorded terminals on Windows, the hold for the rest, and the limit documented. |
| Older Codev on Windows ignores a git lock (it removes the directory itself) | Low | High | Documented. On POSIX git refuses a locked `remove --force`. Mixed versions are short-lived because both commands ship in the same package. |
| The refactor of `codev check worktree` changes its output | Low | Medium | Its existing tests must pass unmodified (success criterion). |
| Remote builder branches accumulate (bugfix/task now kept) | High | Low | Visible and lossless. Porch's #1446 decides whether those commits belong on the base branch. |
| Lock reason parsing breaks on a foreign or older format | Low | Low | Any unrecognised lock is a foreign hold, which fails closed. |
| Concurrent `afx cleanup` runs on the same builder | Low | Low | Not coordinated. Removal happens only after evaluation and the re-check, git refuses a missing or locked worktree, and the success line requires verified post-conditions, so the second run fails without claiming success and loses nothing. |
| Something changes after the re-check: a process started on any platform, or a file or hold set on Windows | Low | Medium | Stated, not hidden. The window is short, and the builder session has just been stopped by cleanup itself. On POSIX, git's non-force removal still refuses new files and locks. No worktree lock is taken during cleanup, because a crashed cleanup would then leave something indistinguishable from a hold. |
| The process-table read is slow and part 3 times out (fail-closed refusal) | Low | Low | 15-second limit. The refusal names the timeout, and a re-run is safe because nothing was changed. |
| Local-only repositories (no `origin`) can no longer remove builder worktrees through `afx cleanup` | Low | Medium | Deliberate fail-fast: part 2 cannot be verified. Named in the refusal. `--keep-worktree` still deregisters. |

## References

- Issue #1448 and its thread (instances 2026-08-12 to 2026-12-04; owner's ruling 2026-12-04).
- #1713: success line must be earned (fixed here). #1721: scaffold blocks non-force removal; row
  lost (fixed here). #1545: non-bugfix worktrees left behind (fixed here). #1445: `-i`/`-p`
  selector asymmetry (fixed here). #1446: porch's post-merge record (out of scope; it decides
  whether the kept remote commits ever reach main).
- Spec 1951 (`codev check worktree`), #1950 (`--keep-ignored`, keep list), #389 (orphan shellper
  kill), Spec 1658 (Windows process tree), Spec 1134 (`afx whoami`).
- `git worktree lock` / `unlock` (git-worktree(1)).
