# Plan: afx cleanup removes finished worktrees for every protocol, and honours a hold

**Specification**: [codev/specs/1448-afx-cleanup-gate-worktree-bran.md](../specs/1448-afx-cleanup-gate-worktree-bran.md) (approved 2026-12-04, with the owner's cut: cleanup never deletes the remote branch)

## Executive Summary

The spec's chosen approaches, in build order:

- **The hold is a `git worktree lock`** whose reason is a one-line JSON record. It comes first
  because it has value on its own: git refuses `git worktree remove --force` on a locked
  worktree, so a hold protects even before the new cleanup exists. The spec requires the hold and
  the rule to ship together, and they do, as two commits in one PR.
- **The four-part verdict is a read-only module.** It is built and tested in isolation before
  anything destructive changes. Part 2 is a refactor of `codev check worktree`'s data checks
  (spec approach A), not a copy.
- **Cleanup is rewired onto the verdict.** Evaluate, then act; refuse means nothing changes; a
  re-check sits just before removal; scaffold is deleted, then a non-force `git worktree remove`
  runs; the kept-folder record supports resume; the row is removed only after verification; the
  remote branch is never touched.
- **Docs in both trees.**

There are four phases, kept few as the architect asked. Each phase is one commit. Under the
review trial there are no per-phase consultations. The PR gets its usual review.

**Testing isolation.** This is a constraint on every phase, from the spec and the architect.
Every test that touches git uses scratch repositories: the `codev check` fixtures
(`createFixture()` makes a temp bare `origin` plus a main clone with isolated git config;
`addBuilder()` makes real worktrees under `<main>/.builders/`). Every test that touches
agent-farm state either mocks `../state.js` and `../db/index.js`, as
`air-1950-cleanup-keep-ignored-e2e.test.ts` does, or points `CODEV_AGENT_FARM_DIR` at a temp
directory. `AGENT_FARM_DIR` reads that variable (`packages/core/src/constants.ts:18`). HOME is
faked with `useFakeHome()`. No test reads or writes this workspace's `.builders/`,
`~/.agent-farm/global.db` or the real kept folder. No test starts Tower or a long-lived process:
the process table, the working-directory table and Tower's terminal list are injected.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "hold", "title": "Hold: afx hold / afx unhold, git worktree lock record, afx status Holds"},
    {"id": "verdict", "title": "Cleanup verdict: target resolution, shared data checks, in-use detection"},
    {"id": "action", "title": "Cleanup action: evaluate-then-act, resume, flags, exit codes"},
    {"id": "docs", "title": "Docs: architect role, afx and codev skills, command references (both trees)"}
  ]
}
```

## Phase Breakdown

### Phase 1: Hold

**Dependencies**: None

#### Objective

Deliver the hold end to end: set it, lift it, see it, with the identity rules from the spec. On
its own this phase already blocks hand removal (`git worktree remove --force` refuses a locked
worktree) and the old cleanup's `--force` removal on POSIX.

#### Files to Create / Modify

- `packages/codev/src/commands/check/roots.ts`: `WorktreeEntry` gains `locked: string | null` (the
  reason, unquoted; `''` for a lock with no reason) and `prunable: boolean`. `parseWorktreeList`
  parses the `locked` and `prunable` lines. The module stays pure: no new imports beyond
  `node:path`, so `__tests__/imports.test.ts` stays green unmodified.
- `packages/codev/src/commands/check/c-quote.ts` (new, pure): `unquoteC(text)`. It undoes git's
  `quote_c_style`: a value wrapped in `"…"` with `\"`, `\\`, `\a \b \f \n \r \t \v` and `\NNN`
  octal bytes, decoded as UTF-8; an unquoted value passes through. Git C-quotes any lock reason
  that holds a quote, a backslash, a control character or (by default) a non-ASCII byte. Our JSON
  always holds quotes, so every Codev hold comes back quoted (the architect's note).
  `imports.test.ts`'s ALLOWED/PURE rules are respected: no imports.
- `packages/codev/src/agent-farm/lib/worktree-hold.ts` (new):
  - `HoldRecord { by: string; at: string; reason: string }`.
  - `formatHoldReason(record)`: `{"codevHold":1,"by":…,"at":…,"reason":…}` on one line.
  - `parseHold(lockText)`: `{ kind: 'codev', record } | { kind: 'foreign', text }`. Anything that
    is not exactly that shape is foreign.
  - `validateHoldReason(text)`: 1–200 characters, one line, no C0/C1 control characters and no
    bidi overrides. It reuses the character set of `UNPRINTABLE` in `lib/builder-activity.ts:65`.
    That regex is `/g`, and `.test()` on a global regex carries `lastIndex` between calls, so
    `builder-activity.ts` exports a **non-global** `UNPRINTABLE_CHAR` (same class) that both use.
    The test validates two bad reasons in a row.
  - `holdSetter(identity)`: `architect:<name>`, or `human` **only** when whoami finds no identity
    signal at all. `resolveIdentity()` (`commands/whoami.ts:186`) throws the same `WhoamiError`
    for "no signal" (its final throw) and for invalid or conflicting signals (an invalid
    `CODEV_SITE_MANAGER`, or Site Manager and architect set together). `WhoamiError` therefore
    gains `readonly kind: 'none' | 'invalid'`. `none` maps to `human`; `invalid` refuses the
    command (exit 2) and fails closed. Builder and Site Manager identities return a refusal.
  - `readHolds(mainRoot)`: one `git worktree list --porcelain` via `execFile` with argv. Returns
    `{ ok: true, holds: Array<{ path, builderId, hold }> }` for locked entries under
    `<mainRoot>/.builders/`, or `{ ok: false, reason }`.
  - `setHold(mainRoot, worktreePath, record)` / `liftHold(mainRoot, worktreePath)`:
    `git worktree lock --reason <json> <path>` / `git worktree unlock <path>`, both argv-only.
- `packages/codev/src/agent-farm/lib/cleanup-target.ts` (new): `resolveCleanupTarget(selector)`,
  the spec's one chain, shared by `afx hold`, `afx unhold` and (in phase 3) `afx cleanup`:
  1. a registry row via `findBuilderById` / `findBuilderByIssue` (`lib/builder-lookup.ts`, which
     also fixes #1445);
  2. else a registered git worktree under `.builders/`: an exact directory name, or exactly one
     `<protocol>-<id>[-<slug>]` match (for `-i`, `bugfix-<issue>`). Two or more matches refuse
     and list them. A plain directory refuses.

  The result carries `{ row: Builder | null, key: string, worktree: string, present: boolean,
  branch: string | null, locked: string | null }`. The branch and lock always come from
  `git worktree list` (spec: "the branch always comes from git"). `-t` keeps `findTaskBuilder` as
  step 1 for task ids.

  `key` is the target's **stable identity**: the worktree's directory name under `.builders/`
  (`air-2071`), whether or not a row exists. The kept folder (`keptDirFor(…, key)`) and its
  record use it, so a builder cleaned with a row, kept with `--keep-worktree`, and later cleaned
  as a left-behind worktree always meets the same kept folder. Today `keptDirFor` is called with
  `builder.id`; phase 4 documents the new spelling.

  A **detached HEAD** worktree (no branch) is refused at resolution with
  `<path> has a detached HEAD; afx cleanup judges a builder's branch`. That is a target that
  cannot be resolved, so exit 2.
- `packages/codev/src/agent-farm/commands/whoami.ts`: `WhoamiError` gains
  `readonly kind: 'none' | 'invalid'`. The final throw is `none`; the two Site Manager throws
  (`whoami.ts:192`, `:198`) are `invalid`. Messages are unchanged, so `afx whoami` behaves as
  before.
- `packages/codev/src/agent-farm/commands/hold.ts` (new): `hold({ target, reason })` and
  `unhold({ target, humanApproved })`. Identity comes from `resolveIdentity()`
  (`commands/whoami.ts:186`) through `holdSetter`: `WhoamiError` with `kind: 'none'` is `human`,
  and `kind: 'invalid'` refuses with exit 2. Messages and refusals follow the spec:
  - already held, naming the existing hold;
  - not the setter, naming the setter;
  - a foreign hold needs `--a-human-explicitly-approved-this`;
  - a builder or the Site Manager is refused;
  - a target with no worktree is refused.
- `packages/codev/src/agent-farm/cli.ts`: register
  `afx hold <target> --reason <text>` and `afx unhold <target> [--a-human-explicitly-approved-this]`.
- `packages/codev/src/agent-farm/commands/status.ts`: a `Holds:` section after the builders
  (text) and, in JSON, `holds` / `holdsError` in `emitStatusJson`. It ignores the owner filters.
  On a failed read it prints `Holds: could not be read: <why>`.

#### Deliverables

- [ ] Lock-reason record, C-unquote, worktree-list parsing of `locked`/`prunable`.
- [ ] Shared target resolution (`cleanup-target.ts`), used by hold/unhold now and cleanup in
      phase 3.
- [ ] `afx hold` / `afx unhold` with identity rules.
- [ ] `afx status` text and JSON holds.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] Spec success criteria covered here: the hold criterion (set, visible in
      `git worktree list`, `afx status` text and JSON for a registered builder and a
      left-behind worktree); the unhold criterion (setter, other identity refused, flag
      allows; builder, Site Manager and no-worktree target refused; reason validation; quotes,
      `$(…)` and backticks stored verbatim and not executed); the `afx status` read-failure
      criterion; the `-i`/`-p` selector criterion (#1445).
- [ ] `pnpm --filter @cluesmith/codev build` and `test` pass. The `codev check` suite passes
      unmodified, apart from new cases added to `roots.test.ts`.

#### Test Plan

- `packages/codev/src/commands/check/__tests__/roots.test.ts` (extend). This covers
  `parseWorktreeList` with `locked`, `locked <plain>`, `locked "<c-quoted>"` and `prunable`, plus
  a round trip against a real scratch worktree locked with a reason holding `"`, `\`, `$(x)`, a
  backtick and `é`. The real repo is a `createFixture()` scratch repo.
- `packages/codev/src/commands/check/__tests__/c-quote.test.ts` (new): escapes, octal UTF-8,
  unquoted passthrough, a malformed quote.
- `packages/codev/src/agent-farm/__tests__/spec-1448-hold.test.ts` (new). It uses scratch repos
  via the check fixtures, with `resolveIdentity` mocked per case and the state module mocked with
  a registry row or none. Cases:
  - set, then set again (refused);
  - unhold by the setter;
  - unhold by another architect: refused, then allowed with the flag;
  - a foreign lock (made with plain `git worktree lock`), which needs the flag;
  - builder and Site Manager callers refused;
  - conflicting identity signals (Site Manager and architect set together, or an invalid
    `CODEV_SITE_MANAGER`) refused with exit 2, not treated as `human`;
  - no identity signal at all gives `by: "human"`;
  - a `shell` row refused;
  - reason validation, including a 201-character reason, a newline, `\x1b` and a bidi override,
    and two bad reasons validated back to back (the `/g` `lastIndex` trap);
  - a hold on a left-behind worktree (no row);
  - `-i 7` and `-p 7` resolve the same bugfix builder;
  - two directories matching an id are refused;
  - a detached-HEAD worktree under `.builders/` is refused (exit 2);
  - a plain directory is refused.

  After each successful `hold`, a non-force and a `--force` `git worktree remove` are both
  asserted to refuse. The existing `spec-1134-whoami.test.ts` and `spec-2041-whoami.test.ts`
  gain an assertion on `kind` and otherwise pass unchanged.
- `packages/codev/src/agent-farm/__tests__/spec-1448-status-holds.test.ts` (new). It follows
  `bugfix-1901-status-json.test.ts`'s pattern, with Tower mocked down. It covers text and JSON
  with one Codev hold and one foreign hold; with `--mine` filtering out every builder while the
  holds stay; and with a failing `git worktree list`, which gives `holds: null` plus `holdsError`.

### Phase 2: Cleanup verdict

**Dependencies**: Phase 1 (`cleanup-target.ts`, `worktree-hold.ts`, `WorktreeEntry.locked`)

#### Objective

A read-only function that answers the four-part rule for a target and returns every failing
reason, with no side effects. Its output is the exact reason text the spec specifies. It is not
yet wired into `afx cleanup`, so nothing destructive changes in this phase.

#### Files to Create / Modify

- `packages/codev/src/commands/check/worktree.ts` (refactor, behaviour unchanged for
  `codev check worktree`):
  - Extract `assessWorktree(argument, options & { honourSkips: boolean; submodules: boolean })`
    out of `buildWorktreeReport`. The existing `checkWorktree` calls it with
    `{ honourSkips: true, submodules: false }`, so its report is unchanged by construction.
    Cleanup calls it with `{ honourSkips: false, submodules: true }`. That is the spec's
    "`check.skip` does not apply to cleanup".
  - Add `assessBranch(branch, tip, options)`: the PR lookup plus `checkCommits` against a branch
    tip with no worktree, for the resume path (worktree already gone). The `Target` type gets a
    nullable path; `checkCommits` reads only `tip`/`branch` (verified: `checkCommits`, `worktree.ts:313-351`).
  - With `submodules: true`, a **submodule** read is added: `git -C <wt> submodule status`. An
    initialized submodule becomes a part 2 reason. With `submodules: false`, which is
    `checkWorktree`'s setting, the read never runs.
  - `allow-list.ts`: add `submodule status` to the read-only git allow-list, with a reason, in
    `allow-list.test.ts`. The reason records that `status` is porcelain which re-enters git once
    per submodule, but only to read: the `submodule.<name>.update = !cmd` hook applies to
    `update`, never to `status`.
- `packages/codev/src/lib/platform/processes.ts`, `posix/processes.ts`, `windows/processes.ts`:
  two new capability methods that fail **loudly** instead of resolving `[]`. The existing
  `census()` is unchanged, because Tower's `/health` depends on its resolve-empty behaviour.
  - `strictCensus(timeoutMs)`: same entries as `census()`. On POSIX it rejects on a `ps` error or
    timeout. On Windows it delegates to the existing census, which already rejects.
  - `workingDirectories(timeoutMs)`: `{ supported: true, cwds: Map<pid, path> }` or a
    rejection.
    - Linux reads `/proc/<pid>/cwd` for every pid and skips EACCES/ENOENT.
    - macOS runs one `lsof -w -d cwd -Fpn` (measured on this machine: about 1.1 s, exit 0, 695
      processes, `p<pid>`/`n<path>` records) and parses the `p`/`n` pairs.
    - Windows returns `{ supported: false }`. The spec's Windows limit is covered by command-line
      matching plus Codev-recorded terminals.
- `packages/codev/src/agent-farm/lib/worktree-users.ts` (new):
  - `classifyWorktreeUsers(input)` (pure). Its inputs are:
    - the census and the cwd map;
    - the worktree's real path;
    - the shellper entries (`SHELLPER_MARKER`, with cwd read from the JSON config, as
      `killShellperProcesses` does today);
    - Tower's live terminals, or `null` when Tower is unreachable;
    - the builder's own terminal id.

    It returns `{ stop: ProcessCensusEntry[], blockers: Array<{ pid, command, terminal?: { id,
    label } }> }`. `stop` holds the own session's shellper plus orphan shellpers, as **census
    entries**, not bare pids. Windows teardown (Spec 1658) needs each entry's `creationTime`
    (`rootStartTime`) and the `sessionId` from its config (`jobName`), as `killMatchingShellpers`
    uses them at `cleanup.ts:153-178`. The classification follows the spec:
    - a process uses the worktree when its cwd is inside it, or its command line names a path
      in it at a path boundary;
    - the own session is the shellper tree holding the builder's recorded terminal;
    - an orphan is a shellper in the worktree that no live Tower terminal's pid falls under;
    - with Tower unreachable, every non-own shellper is a blocker, named
      `shellper <pid> in the worktree; start Tower so cleanup can tell whose it is`;
    - a terminal labelled `Dev: …` (the label `afx dev` sets, `commands/dev.ts:150`) is named
      `afx dev server running from it (terminal <id>); stop it with afx dev --stop`.
  - `probeIntegrationPaths(paths, worktreeReal)`: expand `~/`, realpath each path; when realpath
    fails with ENOENT, follow `lstat`/`readlink` by hand so a dangling link into the worktree
    still counts; any other error is a reason; ENOENT with no link is not.
  - `integrationPathsSetting(raw, source)`: validation (array of non-empty strings, each
    absolute or `~/`-prefixed), naming the key and file through `findConfigSource`.
- `packages/codev/src/lib/config.ts`: `cleanup.integrationPaths?: string[]` with a doc comment.
- `packages/codev/src/agent-farm/lib/keep-files.ts`: add `keptRecordFor(dir)` (gives
  `<dir>.kept.json`) and `readKeptRecord` / `writeKeptRecord` (`{ worktree, branch, tip, at }`).
  They land here because the verdict reads the record. Phase 3 writes it.
  `listKeepCandidates` is **unchanged**: `check-worktree.test.ts` and the `air-1950` suites use
  it. Cleanup's narrower candidate list is a new selector beside it, `cleanupKeepList(worktree,
  report)`: Part 2's `ignored.keep` plus spawn's **regular** scaffold files, never links.
- `packages/codev/src/agent-farm/lib/cleanup-verdict.ts` (new):
  `evaluateCleanup(target, { force, now })` → `{ reasons: string[]; facts }`.
  - `facts` carries what action needs: the judged tip, the keep list, the `stop` census entries,
    and the report.
  - It also reads the **kept-folder record** (phase 3's `readKeptRecord`, delivered here so the
    verdict can use it). A kept folder that exists and is not this worktree's own earlier copy
    becomes a reason in the `Kept …` block, so it exits 1 and changes nothing, as the spec's
    criterion lists it. Phase 3's action step 1 re-reads it as the atomic guard.
  - It runs parts in a fixed order, each independently, and collects every reason:
    - part 4 from `target.locked`;
    - part 3 (processes via the new strict reads with a 15 s limit; integration paths);
    - parts 1–2 via `assessWorktree({ honourSkips: false })`.
  - Part 1 is skipped under `force`, and skipping it also skips the PR lookup. One consequence:
    for a squash-merged lane whose remote branch the forge auto-deleted, the `merged.head ===
    tip` exemption in `checkCommits` needs the PR. So `--force` can refuse what plain cleanup
    removes. That follows from the spec ("`--force` skips the PR lookup"). The reason line adds
    `(--force skips the PR lookup; run without --force to count the merged PR's head)`, and a
    test covers it.
  - No `origin` gives `no origin remote: cannot verify that commits are saved`. `requireOrigin`'s
    throw is caught and mapped, not let through as an exit-2 error.
  - The reason text comes from one function, `reasonLines(...)`, so phase 3 and the tests share
    the wording.
  - It refuses (as an error, which phase 3 maps to exit 2) when `process.cwd()` is inside the
    target.

#### Deliverables

- [ ] `assessWorktree` / `assessBranch` exported; `codev check worktree` unchanged.
- [ ] Strict census and working-directory reads, per platform.
- [ ] `worktree-users.ts`, `cleanup.integrationPaths`, `cleanup-verdict.ts`.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] For each blocker in the spec's "Each of these keeps the worktree" criterion, and for
      several at once, `evaluateCleanup` returns exactly the specified reason lines and calls
      no mutating git or kill function. A recording spawn asserts that only allow-listed
      read-only git argv ran.
- [ ] `codev check worktree`'s existing suites (`check-worktree.test.ts`,
      `check-worktree-stubs.test.ts`) pass **unmodified**.
- [ ] Build and tests pass.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/spec-1448-cleanup-verdict.test.ts` (new). It uses
  real scratch worktrees via `createFixture` and `addBuilder`, with `mergeBuilder` /
  `squashBuilder` for merged PRs and `prSearchOverride` / `prViewOverride` for the forge.
  - **Data cases:** open, closed and no PR; forge error; untracked source file; modified
    tracked file; unpushed commit; keep-list symlink; `origin` unreachable (bare repo moved
    away); no `origin`; an initialized submodule (a local scratch submodule repo); `--force`
    skipping part 1.
  - **Process and integration cases,** with an injected census, cwd map and Tower list: cwd in
    a subdirectory; a command line naming a file in the worktree; a path-boundary non-match
    (`.builders/air-17` vs `air-1709`); a `Dev:` terminal; the builder's own shellper tree
    (exempt, and in `stop`); an orphan shellper (exempt, in `stop`); Tower down (non-own
    shellper blocks); a strict census rejection; a cwd-read timeout.
  - **Integration-path cases:** a symlink into the worktree; a dangling symlink into it; an
    unreadable path (a chmod 000 directory, POSIX only); a missing path (not a reason); an
    invalid setting.
  - **Holds:** a Codev hold; a foreign lock.
  - **Kept folder:** one with no record, and one whose record names another worktree or tip.
    Both are reasons. A record that matches is not a reason.
  - **`--force` on a squash-merged lane** whose remote branch was deleted: a reason carrying
    the hint. The same lane without `--force` is removable.
  - A case with three blockers checks that three reasons come back in a stable order.
- `packages/codev/src/agent-farm/__tests__/spec-1448-worktree-users.test.ts` (new): the pure
  classifier on hand-built tables, plus the lsof `-Fpn` parser on captured output.
- `packages/codev/src/__tests__/processes-capability.test.ts` (extend). It covers strict census
  rejection versus `census()` resolving `[]` under the same failing `ps` (`execFile` mocked),
  `/proc` reading on a fake root, and Windows `workingDirectories` returning `supported: false`.

### Phase 3: Cleanup action

**Dependencies**: Phases 1–2

#### Objective

`afx cleanup` follows the spec: evaluate, refuse with nothing changed, or act in the spec's ten
steps, resume after a partial failure, and never delete a remote branch. It also covers the new
flags, the exit codes, and the VS Code command that consumes them.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/commands/cleanup.ts` (rewrite of `cleanup()`/`cleanupBuilder()`):
  - **Resolution** goes through `resolveCleanupTarget`. `findTaskBuilder`/`findProjectBuilder`
    stay exported, because `cleanup-task-builders.test.ts` covers them.
  - **`shell` rows** keep today's path: kill the terminal, remove the row, exit 0.
  - **`--keep-worktree`:** stop the session (Tower kill plus the `stop` entries from the session
    classification, with no rule evaluated), delete stale file tabs, dismiss held mail, remove
    the row, call porch-state cleanup unchanged, and exit 0. `--force` is ignored with it.
    It skips the "cwd inside the target" refusal on purpose: that refusal guards removal, and
    nothing is removed here.
  - **Present worktree:** run `evaluateCleanup`. If it returns reasons, print the
    `Kept … Nothing was changed.` block and exit 1. Otherwise run the spec's action steps 1–10:
    1. Settle the kept folder (record check).
    2. Stop the session: `TowerClient.killTerminal`, then
       `killShellperProcesses(worktree, { only })`, where `only` is the verdict's `stop` census
       entries. The signature gains that optional second argument. With it, the POSIX and
       Windows matchers kill only entries whose pid is in `only` and which still match the
       worktree. Windows keeps each entry's `creationTime` and `sessionId` for job teardown.
       Without it, behaviour is unchanged, so `cleanup-shellper-kill.test.ts` and
       `windows-sweeps.test.ts` pass as they are. A dev PTY started after evaluation is
       therefore not killed silently: it shows up at the re-check. Then `waitForTreeExit` with
       a 10 s limit.
    3. Re-check: the hold (worktree list), the processes (the verdict's strict reads again), the
       uncommitted files and the tip. The uncommitted-file check reuses the existing
       `hasUncommittedChanges(worktree, mainRoot)`, which stays exported with its contract
       unchanged, so `spec-1951-builder-scaffold.test.ts` passes as it is. Any change gives exit
       1 with the row kept.
    4. Keep-list copy (see the `keep-files.ts` changes below).
    5. Delete scaffold: `unlink` for links and files, and `rm` with `recursive` only for the
       write-guard directory's own files. Each path comes from the shared classifier.
    6. Remove the worktree. POSIX: `git worktree remove <path>` with argv and **no** `--force`.
       Windows: `removeWorktreeDirectory` plus `git worktree prune`, unchanged.
    7. Delete the local branch: `git branch -D <branch>` only after `git rev-parse <branch>`
       equals the judged tip.
    8. Verify the post-conditions (path gone, not in the worktree list, branch gone). A failure
       gives exit 2 with the row kept.
    9. Touch no remote branch (the old `deleteRemoteBranch` and the forge PR lookup are
       deleted).
    10. Delete stale file tabs (`deleteFileTabsByPathPrefix`, kept from today's #474 step),
        dismiss mail, remove the row, call porch-state cleanup unchanged, prune, refresh the
        overview, and print the success line, which always says `remote branch kept`.
  - **Resume** (worktree absent and not listed, or listed only as `prunable` and unlocked):
    prune, `assessBranch` the row's branch if it exists locally, delete it or keep it (exit 1),
    then remove the row (exit 0). A listed lock on a missing path is still a hold.
  - **Every git call** goes through one argv-only helper, `gitArgv(args, cwd)`, using `execFile`
    with no shell. `run()` from `utils/shell.js` is no longer used in this file.
  - **Exit codes:** `cleanup()` returns `0 | 1 | 2`. Errors that are failures raise a typed
    error that the CLI maps to exit 2. That covers a target that cannot be resolved, a detached
    HEAD, a cwd inside the target, an `invalid` identity, a removal step or post-condition
    that failed, and configuration that prevents evaluation. `fatal()`
    (`utils/logger.ts:67`, which exits 1) is no longer used in this file.
- `packages/codev/src/agent-farm/lib/keep-files.ts`:
  - `keepFiles(..., { into: 'new' | 'existing' })`. In `existing` mode it copies each file to
    `dst.tmp-<pid>`, verifies the checksum, then renames it over `dst`. On failure it removes only
    its own `.tmp-*` files and **never** the folder. `new` is today's behaviour, unchanged.
  - Cleanup copies `cleanupKeepList(...)` (phase 2), then writes the record with
    `writeKeptRecord` only after a complete, verified copy.
  - The success line counts keep-list files and scaffold files apart.
- `packages/codev/src/agent-farm/cli.ts`, the cleanup command:
  - Add `--keep-worktree`.
  - Change the help text for `--force` to "waive the merged-PR requirement only".
  - `--keep-ignored` prints the spec's note.
  - Set `process.exitCode = code` (not `process.exit`, so buffered output flushes), with 2 on a
    thrown failure. The three pre-flight exits at `cli.ts:593-604` (invalid issue id, no
    selector, selectors combined) change from 1 to **2**, because they are bad arguments under
    the spec's exit codes. Today the action exits 1 on every error.
- `apps/vscode/src/commands/cleanup.ts`. `execCodevCli` rejects with `{ code, stdout, stderr }`
  (`apps/vscode/src/cli-process.ts:69-71`). On `code === 1` the command shows a **warning** with
  the `Kept …` lines from stdout and does not refresh as if the builder were removed. On other
  failures it shows the error as today. This command is the only production consumer of
  cleanup's exit status besides the CLI; nothing else imports `commands/cleanup.ts`, verified
  with a grep.

#### Deliverables

- [ ] New cleanup flow, resume, kept-folder record, `--keep-worktree`, narrowed `--force`, no
      remote deletion, exit codes 0/1/2.
- [ ] VS Code command reads the new exit codes.
- [ ] Existing cleanup tests updated where they asserted type-based behaviour.
- [ ] **Windows workflow run** (this phase carries it; see Test Plan).

#### Acceptance Criteria

- [ ] All remaining spec success criteria are covered: the per-type happy path; non-force
      removal; refusal changes nothing; every reason printed; `--force` semantics; remote
      branch never deleted; races caught at the re-check; partial failure gives exit 2 with the
      row kept; resume; `--keep-worktree`.
- [ ] Build and tests pass; the VS Code tests pass.
- [ ] The Windows workflow run on `builder/spir-1448` is green and linked in the PR.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/spec-1448-cleanup.test.ts` (new). It drives
  `cleanup()` against real scratch worktrees (check fixtures, real git, real removal inside the
  temp tree). The setup:
  - `CODEV_AGENT_FARM_DIR` points at a temp directory, so the kept folder and record are scratch;
  - the state module is mocked with a registry row per case, or none;
  - `getGlobalDb` / mailbox are mocked;
  - `TowerClient` is mocked (live terminals list, `killTerminal`, `refreshOverview`);
  - the process capability is mocked (strict census, cwd map, `killSessionTree`,
    `waitForTreeExit`).

  Cases:
  - **Happy path for each builder type:** `spec`, a `spec` row with `protocolName: 'aspir'`,
    `protocol` (air, experiment), `pir`, `bugfix`, `task` and `worktree`. Each has scaffold
    (including the write-guard files and a spawn link to the main checkout's `.env`), an ignored
    keep-list file and an ignored `node_modules/`. Assertions: the worktree is gone; the branch
    is gone; `origin/<branch>` is still at its tip; the row was removed; the kept folder holds
    the keep-list file and the scaffold files but not `node_modules`; the link's target in the
    main checkout is intact; the success line says `remote branch kept`; exit 0. A recording
    spawn proves no `--force` and no `push --delete` was passed.
  - **Refusal changes nothing:** for a representative subset of blockers (open PR, uncommitted
    file, process, hold, no `origin`), the killTerminal/killSessionTree mocks are not called,
    `removeBuilder` is not called, the worktree, branches and kept folder are unchanged, and the
    exit is 1. Each blocker's exact text is already asserted in phase 2's suite.
  - **`--force`:** an open PR with clean data is removed, with `origin/<branch>` intact. With a
    hold, a process, or uncommitted work, the worktree is kept.
  - **Races,** using hooks in the mocks between step 2 and step 3: a file written, a commit made,
    a hold set or a process started gives exit 1 with the row kept. With the re-check stubbed
    out and a file written after it, git's non-force removal refuses (POSIX) and cleanup exits 2
    with no success line.
  - **Partial failure and resume:**
    - removal made to fail (a read-only directory on POSIX) gives exit 2 with the row kept, and a
      re-run reuses the kept folder (its record matches) and completes;
    - branch deletion made to fail gives exit 2, and a re-run takes the resume path;
    - a row whose worktree was removed by hand: with a pushed branch, exit 0; with an unpushed
      commit, branch and row kept and exit 1; with no branch, exit 0;
    - a missing path that is still locked is kept as a hold;
    - a kept folder with a foreign record or no record gives exit 1 with nothing changed
      (the verdict reason from phase 2), including no session stopped.
  - **`--keep-worktree`:** session stopped, row removed, worktree and branch untouched; a later
    `afx cleanup -p <dir>` reaches it through the left-behind fallback.
  - **Rowless target end to end:** a left-behind `.builders/air-2071` with a keep-list file and
    regular scaffold files is cleaned with no row. The kept folder is
    `<agent-farm>/kept/<workspace>/air-2071` with its record. A removal made to fail, then a
    re-run, reuses that same folder. A row-backed builder with `--keep-worktree`, then cleaned
    rowless, lands in the same folder too (the `key` rule).
  - **Hold lifecycle end to end:** `afx hold` → `afx cleanup` exits 1 with nothing changed →
    the setter runs `afx unhold` → the same `afx cleanup` exits 0 and removes.
  - **Detached HEAD:** a worktree checked out detached gives exit 2 with nothing changed.
  - **File tabs:** stale file-tab rows under the worktree path are deleted on success
    (`deleteFileTabsByPathPrefix` called) and left alone on a refusal.
  - **Argv safety:** a branch name and a hold reason containing quotes, `$(…)` and backticks.
- `packages/codev/src/agent-farm/__tests__/air-1950-keep-files.test.ts` (extend): `into:
  'existing'`, tmp-and-rename semantics, and that a failure never removes the folder.
- `packages/codev/src/agent-farm/__tests__/spec-1448-cleanup-cli.test.ts` (new): the
  commander action in `cli.ts`, with `cleanup()` mocked. It covers an invalid issue id, no
  selector and two selectors (each exit 2); a returned 1 (exit 1); a thrown failure (exit 2).
  Each is read from `process.exitCode`.
- Existing tests updated only where they encoded the old type-based behaviour:
  `air-1950-cleanup-keep-ignored(-e2e).test.ts`, `spec-1658-cleanup-worktree-removal.test.ts`,
  `spec-1313-cleanup-dismiss.test.ts`, `air-1477-cleanup-dismiss-invocation.test.ts` and
  `cleanup-preserve-status.test.ts`. Each change is named in the PR body.

  These pass **unchanged**, because the exports they use keep their contracts:
  - `cleanup-shellper-kill.test.ts` and `windows-sweeps.test.ts`: `killShellperProcesses(path)`
    with no second argument;
  - `spec-1951-builder-scaffold.test.ts`: `hasUncommittedChanges`;
  - `cleanup-task-builders.test.ts`: `findTaskBuilder` / `findProjectBuilder`.
- `apps/vscode/src/__tests__/cleanup-command.test.ts` (new, in that package's vitest setup):
  exit 1 shows a warning with the kept lines and no success toast; exit 2 shows an error; exit 0
  shows success.
- Before pushing tests, run `node scripts/tmp-residue-check.mjs`, as the repository requires for
  temp-tree tests.
- **Windows workflow (this phase):** after the phase 3 commit is pushed, run
  `gh workflow run windows.yml --ref builder/spir-1448 -f purpose='Spec 1448: cleanup removal, process detection (command line), holds, keep-folder resume' -f suites=true`.
  The run is linked in the PR. It covers phase 2's platform code too, since that is already on
  the branch. A Windows-only failure is fixed in this phase before the PR is opened.

### Phase 4: Docs

**Dependencies**: Phase 3 (documents the shipped behaviour)

#### Objective

Every place an architect or adopter learns about cleanup describes the new rule, the hold and
the pre-removal check, in both trees, byte-identical where pairs must be.

#### Files to Create / Modify

- `codev/roles/architect.md` and `codev-skeleton/roles/architect.md` (identical today; kept
  identical), "Closing the loop":
  - what `afx cleanup` now decides, and that a kept worktree's reasons are to be read, not
    worked around;
  - the **pre-removal check** for any removal outside `afx cleanup`;
  - `afx hold` / `afx unhold` and when to set a hold (the moment a worktree becomes
    load-bearing);
  - `cleanup.integrationPaths`;
  - the stale `--keep-ignored` line (line 109) rewritten.
- `afx` skill, four copies: `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
  `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`.
  Each covers the `afx cleanup` section (the rule, flags, exit codes, remote branch never
  deleted) and new `afx hold` / `afx unhold` entries.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
  the `afx cleanup` section (lines 736-770 and 611-645 today, where `--keep-ignored` "removal is
  forced" is now false), plus new `afx hold` / `afx unhold` sections.
- `codev/resources/commands/codev.md` plus its skeleton twin (lines 421-489 today): where
  `codev check worktree`'s docs point to `afx cleanup --keep-ignored`, say that cleanup now keeps
  those files by default. `codev check worktree`'s own printed text is unchanged, per the spec
  criterion. The four `codev` skill copies are **not** edited: they only recommend running
  `codev check worktree` before cleanup, which stays true. They change only if the grep sweep
  below finds a false statement in them.
- Any other mention found by a repository-wide grep (`afx cleanup`, `keep-ignored`,
  `git worktree remove`, `preserved`) across `codev/`, `codev-skeleton/`, `.claude/`, `.codex/`,
  `CLAUDE.md`/`AGENTS.md` and `INSTALL.md` that states the old type-based behaviour. Each edit
  is applied in both trees, and CLAUDE.md and AGENTS.md stay byte-identical if touched.
- `codev/state/spir-1448_thread.md`: phase notes (committed with the PR).

#### Deliverables

- [ ] Role doc, skills, command references, codev check docs, grep sweep.

#### Acceptance Criteria

- [ ] `cmp codev/roles/architect.md codev-skeleton/roles/architect.md` and each other
      byte-identical pair (skill copies where they were identical before, `CLAUDE.md` /
      `AGENTS.md`) report no difference.
- [ ] A grep for the old behaviour (`Worktree preserved`, "removal is forced", "always
      removed" for bugfix/task) finds nothing outside historical specs, plans and reviews.
- [ ] Build and tests pass, including any doc-sync tests the repository runs over skills and
      skeleton.

#### Test Plan

- `cmp` over the pairs and the grep sweep are run and quoted in the PR.
- The repository's existing skeleton and doc-sync tests run in `pnpm test`.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The refactor of `buildWorktreeReport` changes `codev check worktree`'s output | Low | Medium | Its two suites must pass unmodified (phase 2 criterion). The submodule read is cleanup-only. |
| `imports.test.ts` / the allow-list reject the new pure module or `submodule status` | Medium | Low | Both are updated deliberately, with reasons, in the same phase. That is the audit's purpose. |
| lsof is slow or noisy on a loaded macOS machine | Low | Low | 15 s limit, fail-closed, reason names it. One call, `-d cwd` only (about 1.1 s measured). |
| Shellper classification misreads a live terminal as an orphan and kills it | Low | High | Orphan means no live Tower terminal pid falls under it. Tower down means non-own shellpers block rather than being killed. Covered by classifier tests. |
| A test touches the real workspace or registry | Low | High | Fixtures under `os.tmpdir()`, `CODEV_AGENT_FARM_DIR` temp, state, db and Tower mocked, `useFakeHome()`, `tmp-residue-check`. |
| Windows-only failures in removal or detection | Medium | Medium | The phase 3 Windows workflow run is required green before the PR. |
| VS Code users see "failed" for a refusal | Medium | Low | Phase 3 maps exit 1 to a warning showing the reasons. |

## Documentation Updates

Phase 4 covers every user-facing doc. Architecture and lessons routing (`arch.md`,
`arch-critical.md`, `lessons-learned.md`, `lessons-critical.md`) happens in the Review phase, per
the protocol. Candidates: the hold as a git worktree lock (cold `arch.md`, Agent Farm
Internals), and "cleanup never removes the only copy" (cold).
