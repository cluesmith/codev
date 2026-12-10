# Plan: Porch's Records Reach the Base Through the PR; Merged Work Never Shows as Waiting

**Specification**: [codev/specs/1229-porch-terminal-state-protocol-.md](../specs/1229-porch-terminal-state-protocol-.md)

## Executive Summary

The spec chose option (a): **nothing a merge needs is written after it.** It was approved with the
owner's ruling main-190, under which SPIR and ASPIR verify before the merge and the human's
`verify-approval` is asked only when the architect asks for it. The plan builds this in eleven
phases, ordered so that each phase uses only what an earlier one delivered:

1. **Safe state writes.** Porch's one writer, `writeStateAndCommit`, refuses the base branch and a
   detached HEAD, and pushes to the branch's push remote. This phase also adds the opt-in that lets
   tests run porch's git for real (S12, S13, and the harness S19 needs).
2. **The gate-to-PR tie and forge reads.** Every gate request records its PR (`GateStatus.pr`).
   One pure module states the display rule (contract 2), and one reader asks the forge for a PR's
   state (S5, S6).
3. **Porch's readers.** `porch pending` and `porch status` apply the rule (S4, S5, the stranded
   wording).
4. **Tower's readers.** The overview, `afx status`, the machine read and `codev doctor` apply the
   same rule, within the Spec 1647 forge budget (S1, S2, S3).
5. **The dashboard.** The builder card says `PR #N merged`, and the attention list shows a
   follow-on PR as its own row (S1 display, S20).
6. **The head-bound merge.** The merge task names the PR and the head, and the forge presets
   refuse any other head. `--merged` writes nothing, and a post-merge write says it will not
   reach the base (S6 rest, S7, S8, S10, S11).
7. **Verify before the merge.** SPIR and ASPIR verify before the merge, with `porch verify --ask`
   (S9a, S9b, S9c).
8. **The six-protocol end-to-end.** A scratch repository with a fake forge proves that every
   PR-carrying protocol leaves the base terminal at the merge, with no commit after it (S9).
9. **`porch repair`, the listing:** the dry run (S14).
10. **`porch repair --apply`** (S15, S16).
11. **The protocol text in both trees.** A single "Merge last" partial is included by all six
    protocols, the roles, prompts and skills are updated, and a test checks the text (S17, S18).

Phases 1 to 5 change what readers show and how state is written, with no change to the
protocols' order. Phases 6 to 8 change the order and prove it. Phases 9 and 10 repair the records
already stranded, and phase 11 makes the text match the new behaviour.

By default everything ships in one PR, as one commit per phase. Phases 1 to 5 alone already
remove the false **Blocked** rows the owner sees. If the architect wants that in front of the
owner sooner, a checkpoint PR after phase 5 is a natural cut. That choice is the architect's,
so this plan does not take it on its own.

**Three plan-level choices, stated for review:**

- **Real git and forge in tests.** These come from an explicit opt-in. Under `VITEST`, porch's
  git and forge calls stay off unless the environment variable `CODEV_PORCH_TEST_REAL_IO=1` is
  set. That keeps today's suites from spawning `git push` or `gh`. Tests that make claims about
  git or forge effects set the variable, and run against temporary bare remotes, with forge
  concepts overridden by local scripts.
- **Push with `-u` only when the branch has no upstream yet: this departs from contract 8's
  wording, and needs the architect's word at `plan-approval`.** Contract 8 says porch pushes
  "with `-u`". On a fork configured with `pushRemote`, `-u` rewrites the branch's upstream (for
  example from `origin/main`, which a branch cut from the upstream tracks) to the fork, which
  changes the user's configuration. Plain `git push` with `pushRemote` set leaves the upstream
  alone, and porch should behave the same. The original reason for `-u` (new branches get
  upstream tracking) is kept for exactly the case it serves.

  "Has an upstream" means `git rev-parse --abbrev-ref --symbolic-full-name <b>@{upstream}`
  succeeds. If the architect declines, porch always passes `-u`: a one-line change, and S13's
  "`branch.<b>.remote` unchanged" assertion is then dropped.
- **Contract 11's follow-on rule, read narrowly.** An open PR linked to a builder is listed on
  unaffiliated terms (a review outstanding, the PR's own age) when that PR is **not the PR the
  builder's `pr` gate decides**. That gate is decided by its recorded `pr`. A gate not yet
  requested decides the last `pr_history` entry, because that is the PR it will be asked for.
  Read literally ("no gate waiting on that PR"), the rule would also list every builder PR still
  under CMAP, before porch asks anyone. That would undo #927's rule that a PR row appears only
  when porch asks a human about it. S20 holds under both readings.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "state_write_safety", "title": "Safe state writes: base guard, push remote, real-git test opt-in"},
    {"id": "gate_pr_tie", "title": "Gate-to-PR tie and forge PR-state reads"},
    {"id": "porch_readers", "title": "porch pending and porch status read the PR state"},
    {"id": "tower_readers", "title": "Overview, afx status, machine read and doctor apply the PR state"},
    {"id": "dashboard_views", "title": "Builder card and attention list show merged gates and follow-on PRs"},
    {"id": "head_bound_merge", "title": "Head-bound merge task, merge presets, no post-merge records"},
    {"id": "verify_before_merge", "title": "SPIR/ASPIR verify before the merge: porch verify --ask, done, approve, status"},
    {"id": "six_protocol_e2e", "title": "Fake forge and the six-protocol scratch-repository end-to-end"},
    {"id": "repair_listing", "title": "porch repair dry run: scope, PR matching, sources, listing"},
    {"id": "repair_apply", "title": "porch repair --apply: guarded commit, push, printed pr-create"},
    {"id": "protocol_text", "title": "Merge-last text in both trees, roles, prompts and skills"}
  ]
}
```

## Phase Breakdown

### Phase 1: Safe state writes: base guard, push remote, real-git test opt-in

**Dependencies**: None

#### Objective

Porch must never commit a state change on the base branch or on a detached HEAD. It must push a
builder's branch to the remote that git would push that branch to. Every later phase relies on
this writer, and on the test opt-in that lets its git calls run for real.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/git-target.ts` (new). `resolveWriteTarget(worktreeRoot)`
  returns the current branch, the base branch names and the push remote, or a refusal that carries
  its message. It is used by `state.ts` here and by `repair.ts` in phase 10.
  - **Base names:** the symbolic targets of every `refs/remotes/*/HEAD`
    (`git for-each-ref --format='%(symref)' 'refs/remotes/*/HEAD'`), with the `refs/remotes/<r>/`
    prefix removed.
  - **Current branch:** `git symbolic-ref -q --short HEAD`. A failure means a detached HEAD.
  - **Push remote:** `branch.<b>.pushRemote`, then `remote.pushDefault`, then `branch.<b>.remote`,
    then `origin`, each read with `git config --get`. A value of `.` is refused.
  - **Has an upstream:** `git rev-parse --abbrev-ref --symbolic-full-name <b>@{upstream}`
    succeeds. It decides `-u`; see the Executive Summary.
  - **No remote at all** (`git remote` is empty): refused, with a message that porch needs a
    remote to carry the record and that one should be added. The `origin/HEAD` fixes are not
    offered, because they cannot work without a remote.
- `packages/codev/src/commands/porch/state.ts`. The order inside `writeStateAndCommit` decides
  whether existing test fixtures (temporary directories, often not git repositories) keep
  working:
  1. Is git IO on? It is off when `process.env.VITEST` is set and `CODEV_PORCH_TEST_REAL_IO` is
     not `1`. In that case porch calls `writeState` and returns, **exactly as today**: no target
     resolution, no git.
  2. With git IO on (production, or a test that opted in), `resolveWriteTarget` runs **before**
     `writeState`, so a refusal writes nothing.
  3. `writeState`, `git add`, `git commit`, then `git push [-u] <pushRemote> HEAD`, with
     `GIT_TERMINAL_PROMPT=0` (#1919) kept.

  The doc comment is updated (it no longer says `origin`).
- `packages/codev/src/commands/porch/__tests__/helpers/real-repo.ts` (new). The scratch-repository
  harness:
  - a bare `origin`, a clone whose `origin/HEAD` is recorded, and helpers to add a second remote,
    cut a branch, detach, or drop `origin/HEAD`;
  - an isolated git environment (`GIT_CONFIG_GLOBAL` pointing at a temporary file,
    `GIT_CONFIG_NOSYSTEM=1`, fixed author and date), set with `vi.stubEnv` along with
    `CODEV_PORCH_TEST_REAL_IO=1`;
  - `HOME` pointed at a temporary directory, so `loadConfig`'s `~/.codev/config.json` layer and
    anything else that reads home sees an empty home. This follows
    `check/__tests__/helpers/fake-home.ts`.
  - It reuses `createFixture` from `commands/check/__tests__/helpers/git-fixture.ts` where it fits,
    and runs git by absolute path.
- `packages/codev/src/commands/porch/__tests__/spec-1229-base-guard.test.ts` (new).

#### Deliverables

- [ ] `git-target.ts`, the restructured `writeStateAndCommit`, the real-repo harness.
- [ ] Refusal messages that name the branch and the checkout.
  - With remotes but no remote HEAD recorded, the message carries the offline fix (`git
    symbolic-ref refs/remotes/<remote>/HEAD refs/remotes/<remote>/<branch>`) and the online one
    (`git remote set-head <remote> --auto`), with `<remote>` filled in as `origin` when it exists.
  - With no remote at all, the message says a remote is needed.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] **S12:** each of the following refuses, with no file change and no commit:
  - on `main` in a checkout that holds the project's only copy;
  - on `main` in a fork layout, where `origin/HEAD` records the upstream and the push remote is
    `fork`;
  - on a detached HEAD;
  - with no remote HEAD recorded, which prints both fixes. After the offline fix, the same write
    succeeds;
  - with no remote at all, which prints the "add a remote" message and no `origin/HEAD` fix.
- [ ] **S13:**
  - with `branch.<b>.pushRemote=fork`, the commit lands on `fork`, `origin` is unchanged, and
    `branch.<b>.remote` is unchanged;
  - with nothing configured and no upstream, porch pushes to `origin` and sets upstream
    tracking;
  - for a branch cut from `origin/main` (upstream `origin/main`) with `remote.pushDefault=fork`,
    the push goes to `fork` and the upstream stays `origin/main`;
  - with a push remote of `.`, the write is refused.
- [ ] The existing porch suites pass unchanged. They still run without git and without target
      resolution, because the opt-in is not set. A test asserts this: a non-git temporary
      directory, without the opt-in, still gets its `status.yaml` written.

#### Test Plan

Real git in temporary repositories (spec test scenarios 14 and 15):
`spec-1229-base-guard.test.ts` drives `writeStateAndCommit` through `porch approve` and
`porch done` against the harness. It asserts on `git log` and `git rev-parse` of both remotes,
on `git status --porcelain`, and on the file's bytes. It runs on POSIX and Windows: git only, no
shell scripts. Nothing reaches a network remote, the person's Tower or their home directory.

### Phase 2: Gate-to-PR tie and forge PR-state reads

**Dependencies**: Phase 1 (the gate stamp is written through `writeStateAndCommit`)

#### Objective

Give every gate the PR it decides, and give every reader one definition of "is this gate still
waiting", together with one way to ask the forge for a PR's state.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/types.ts`: `GateStatus` gains `pr?: number`, with a doc
  comment (contract 1).
- `packages/codev/src/commands/porch/gate-request.ts` (new). `requestGate(state, gateName,
  extras)` sets `requested_at`, `reviewers` and the other extras. It sets `pr` to the last
  `pr_history` entry's number when there is one. It returns a warning when the gate is `pr` and
  no PR is on record; the warning carries `porch done <id> --pr N --branch B`.
- **Every request site** calls the helper and prints its warning, on stderr for `porch next`
  (its stdout is JSON):
  - `next.ts`: the `parent` review gate (~574) and the build_verify gate (~886-899);
  - `index.ts`: `done()`'s auto-request (~589-602), `gate()` (~779-789), and `approve()`'s
    upgrade gate creation (~858-862).
- `packages/codev/src/lib/pr-state.ts` (new, pure, no imports):
  - `PrState = { state: 'open' | 'merged' | 'closed' | 'not checked'; mergedAt?; headSha?;
    reason? }`;
  - `normalizePrState(state, mergedAt)`, moved here from `commands/check/pr.ts`
    (`normalizeState`);
  - `prStateFromView(data)`: a view with no usable state, or a merged view with no usable
    `mergedAt`, is `not checked` with the reason;
  - `prStateFromLists(n, open, merged)`: membership only, never absence;
  - `gatePrNumber(gateName, gate, prHistory)`: `gate.pr`, else for `pr` the last entry, else null;
  - `gateEnded(gateName, requestedAt, prState)`: contract 2, using
    `MERGE_CLOCK_MARGIN_MS = 300_000`;
  - `prStateWords(n, prState)`: `PR #N merged`, `PR #N closed`, `PR state not checked: <reason>`;
  - `isFullCommitId(s)`: 40 or 64 lowercase hexadecimal characters.
- `packages/codev/src/commands/check/pr.ts` imports `normalizePrState` from the pure module.
  `commands/check/__tests__/imports.test.ts` gains the audited entry for `lib/pr-state.ts`, which
  imports nothing.
- `packages/codev/src/lib/pr-state-read.ts` (new). `readPrState(n, { workspaceRoot, cwd,
  timeoutMs })` runs `executeForgeCommandDetailed('pr-view', { CODEV_PR_NUMBER })` with a bounded
  timeout, and maps the outcome to `PrState`:
  - a timeout becomes `timed out after Ns`;
  - `isRateLimitError` becomes `rate-limited`;
  - a disabled concept becomes `pr-view disabled`;
  - any other failure becomes `unavailable: <first stderr line>`.

  Under `VITEST` without the opt-in it returns `not checked: forge reads are off under test`.
  `setPrStateReaderForTests(fn | null)` lets a unit test inject answers.
- Tests:
  - `packages/codev/src/__tests__/spec-1229-pr-state.test.ts` (new, the pure rules);
  - `packages/codev/src/commands/porch/__tests__/spec-1229-gate-pr-tie.test.ts` (new, the request
    sites).

#### Deliverables

- [ ] `GateStatus.pr`, `gate-request.ts` wired into all five request sites, `pr-state.ts`,
      `pr-state-read.ts`.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] **S6, first half:**
  - each of the five request sites, with a PR on record, writes `pr: N`;
  - a `pr` gate requested with no PR on record is still requested, and the warning names the
    `--pr` command;
  - a non-`pr` gate with no PR on record gets no `pr` and no warning.
- [ ] **S5 (the rule):**
  - a `verify-approval` requested after `mergedAt` is waiting;
  - requested 4 minutes before `mergedAt`, it is waiting;
  - requested 10 minutes before, it has ended;
  - a `pr` gate with its PR merged has ended at any timing;
  - a closed PR ends any gate;
  - an open PR or `not checked` ends none.
- [ ] `prStateFromView` covers:
  - GitHub's `MERGED`, GitLab's `merged`, and Gitea's `closed` with `merged_at`;
  - `OPEN` and `opened`;
  - closed without a merge time;
  - a missing state, and a malformed object.
- [ ] `codev check pr`'s existing tests pass with the moved `normalizePrState`.

#### Test Plan

Unit tests with fixtures. The request-site tests use the existing porch fixture style (a
`status.yaml` in a temporary directory, with git short-circuited). No forge is touched: the
reader is not called in this phase.

### Phase 3: porch pending and porch status read the PR state

**Dependencies**: Phase 2

#### Objective

Stop `porch pending` and `porch status` from reporting gates on merged or closed PRs as waiting,
without hiding anything they cannot prove.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/index.ts`:
  - **`pending()`.** After the existing file-only filter (`isStalePendingGate`, unchanged, older
    `--merged` records included), collect the distinct PR numbers that the surviving gates are
    tied to (`gatePrNumber`). Read them with `readPrState`, four at a time, with no cache between
    runs, at most one read per PR. Each read is bounded to 10 seconds. The whole forge pass has a
    30-second deadline, and any PR not yet answered by then counts as
    `not checked: timed out`. Then:
    - a gate that has **ended** is hidden and counted under its own reason;
    - a waiting gate whose read failed is listed with `PR state not checked: <reason>`;
    - a `pr` gate with no PR on record is listed with `(no PR on record; porch repair checks it)`.

    The hidden line names both reasons, for example "3 on finished or advanced projects, 2 on
    merged or closed PRs". `--all` lists everything.
  - **`status()`.** When the current phase's gate is pending, requested and tied to a PR, or the
    phase is not terminal and a PR is on record, porch makes one `readPrState`, bounded to 10
    seconds:
    - a gate that has ended is not shown as waiting. It is shown as `PR #N merged <time>` or
      `PR #N closed`;
    - for a non-terminal file whose PR reads merged, porch prints
      `PR #N merged <time> on the forge — this file stops before the merge; porch repair lists
      its repair`;
    - a failed read prints `PR state not checked: <reason>` under the waiting gate.

    `--json` carries the same read's result, additively:
    - `gate_pr`: the gate's PR, from the file;
    - `gate_pr_state`: `open`, `merged`, `closed` or `not checked`;
    - `gate_pr_reason`: present when the state is `not checked`;
    - `gate_waiting`: the contract 2 verdict. Existing fields keep their meaning; `gate_status`
      is still the file's word.

    Agents read `--json` (`status-json.test.ts`, `air-1950-porch-dash-c.test.ts`), so it states
    the PR state the same way the human output does (S4). The read happens only in the cases
    above, so a project with no PR on record pays nothing.
- `packages/codev/src/commands/porch/__tests__/spec-1229-pending-forge.test.ts` (new).
- `packages/codev/src/commands/porch/__tests__/pending-stale-gates.test.ts`: update the
  hidden-line text.

#### Deliverables

- [ ] `pending` and `status` apply the rule through the reader.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] **S4:**
  - three gates (open, merged, unreadable) give one listed, one hidden and counted with the
    merged/closed reason, and one listed with the not-checked note;
  - `--all` lists all three;
  - the reader is called once per distinct PR, so two gates on one PR cost one call;
  - gates the file filter already hid cost no call.
- [ ] **S5:** a legacy `verify-approval` with no `pr` field is listed with no forge read. With
      `pr: N` and requested after `mergedAt`, it is listed.
- [ ] **Test 7:** a legacy `pr` gate with no PR anywhere is listed with the
      `(no PR on record; porch repair checks it)` note.
- [ ] **`porch status`:**
  - a stranded project shows the stranded line and no waiting gate;
  - a gate on a closed PR shows `PR #N closed` and is not waiting;
  - a failed read shows the note;
  - `--json` carries `gate_pr`, `gate_pr_state`, `gate_pr_reason` and `gate_waiting` for the
    merged, closed, open and unreadable cases;
  - the existing `--json` tests pass with only those fields added.
- [ ] **Bounds:** a reader that hangs is cut at the per-read bound. With more PRs than the
      deadline allows, the remainder is listed `not checked: timed out`, and `porch pending`
      returns within the deadline plus one bound.

#### Test Plan

Unit tests with fixtures, and the reader injected through `setPrStateReaderForTests` (contract 3).
Output is captured from `console.log`.

### Phase 4: Overview, afx status, machine read and doctor apply the PR state

**Dependencies**: Phase 2

The overlay applies contract 2 literally. Only the `pr` gate ends unconditionally on a merge.
MAINTAIN's `maintain-complete` decides its merge too, but it is "any other gate" there: it ends
only when it was requested at least 5 minutes before `mergedAt`. Under the new ordering it is
approved before the merge, so the margin only matters for a legacy or out-of-band merge within 5
minutes of the request, and then the gate stays shown as waiting until `porch repair`. That is
the safe direction, and it is deliberate.

#### Objective

The Builders panel, VS Code, the dashboard, the machine read and `afx status` stop reporting a
merged or closed PR's gate as blocked. This costs no extra forge call when the PR is in a list
the overview already holds, and at most one `pr-view` per PR per Tower run otherwise.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/overview.ts`:
  - `parseStatusYaml` reads a gate's `pr:` (`^\s{4}pr:\s*'?(\d+)'?\s*$` inside `gates:`) into
    `gatePr[gate]`.
  - A new `discoverBuildersWithStatus(workspaceRoot, stored, ifUnreadable)` returns
    `Array<{ builder: OverviewBuilder; parsed: ParsedStatus | null }>`.
    `discoverBuilders` keeps its signature and return value, and becomes a `map` over it. That
    leaves its roughly 30 `toEqual` assertions in `overview.test.ts`, and `afx status`'s direct
    call, untouched. The overlay works from `parsed`, so it can re-derive from all the gates, not
    only the first one found.
  - A pure `applyGatePrOverlay(row, parsed, lookup)` scans gates in `findBlockedGate`'s order and
    picks the first gate still waiting under `gateEnded`. It then sets:
    - `blocked`, `blockedGate`, `blockedSince`, and `prReady` (`pr` gate waiting);
    - `pr.state`, `pr.reason`, and `pr.merged = (state === 'merged')`;
    - `gatePrNote` (the `prStateWords` text);
    - `prGatePr` (the PR the `pr` gate decides: its `pr`, else the last `pr_history` entry).

    The file's `merged` flag still counts as evidence: it is the older porch's `--merged` record
    (contract 12).
  - `derivePrReady`'s doc comment is updated; it becomes the file-only first pass.
  - `listWorkspaceBuilders(root, active, ifUnreadable, lookup?)` applies the overlay when given a
    lookup.
  - `OverviewCache.buildOverview` reorders to: discover; fetch the lists; resolve the PR states
    of gate PRs and latest PRs; apply the overlay. The states are resolved in this order:
    - the open list (`pr-list`, or the bundle's open half) gives `open`;
    - the recently-merged list gives `merged` with `mergedAt`;
    - `prStateCache` (new, memory only, per workspace) is consulted next. It holds the
      following:
      - **`merged`:** kept for the life of the process.
      - **`closed`:** kept until the PR appears in the open list.
      - **`open`** (a PR the open list did not hold, for example one past `pr-list`'s default
        limit): kept for the life of the process. Because the lists are consulted first, this
        entry gives way to `merged` as soon as the recently-merged list holds the PR. The one
        change it can miss is a PR closed without a merge while outside the open list; that gate
        stays shown as waiting, which is the safe direction.
      - **A failure:** kept for `LIST_TTL_MS`.

      So every PR costs at most one `pr-view` per Tower run, plus one per list period while
      reads fail (S3).
    - Otherwise one `pr-view` runs through `readPrState`. It is single-flight per
      `<workspace>:<PR>`, honours the `ForgeRateLimiter` budget (`budgetKeyFor(backend,
      'pr-view')`), and reports rate-limited as `rate-limited until <T>`.
  - `peekForgeFacts` gains `prStates`. It is built from the held lists and the `prStateCache` and
    never dispatches anything.
- `packages/codev/src/agent-farm/servers/machine-agents.ts`.
  - The order is swapped: `sources.forgeFacts(root)` (today at ~108) is read **before** the
    builders are listed (~101). The builders are then listed with the held-facts lookup, so the
    overlay sets `blockedGate`, `blockedSince` and `pr.merged`, and `builderRow` keeps taking
    `merged` from `builder.pr`. That is one source; the row does not look it up a second time.
  - Unknown means shown as the file says: nothing is hidden on missing evidence.
- `packages/codev/src/agent-farm/commands/status.ts` (`afx status`):
  - with Tower up, the gate is taken from the overview row (`blockedGate`, `blockedSince`,
    `gatePrNote`), matched by `roleId`;
  - with Tower down, local discovery plus one `readPrState` per distinct gate PR (5-second bound)
    and the same overlay;
  - the gate cell and `--json` carry the note. A merged or closed gate prints `PR #N merged` /
    `PR #N closed` in the gate column.
- `packages/types/src/api.ts`. `OverviewBuilder.pr` gains `state?` and `reason?`, with its doc
  saying `merged` is forge-read. It also gains `gatePrNote?: string | null` and
  `prGatePr?: number | null`, both additive and optional.
- `packages/types/src/machine-reads.ts`. The `MachineBuilderPr.merged` doc now says "the forge
  says merged" (contract 3).
- `packages/codev/src/lib/overview-budget.ts` and `packages/codev/src/commands/doctor.ts`.
  `formatOverviewLine` appends the bound: "plus at most one pr-view per gate PR outside those
  lists, once per Tower run" (S3).
- Tests:
  - `packages/codev/src/agent-farm/__tests__/spec-1229-gate-pr-overlay.test.ts` (new);
  - `packages/codev/src/agent-farm/__tests__/spec-1229-afx-status-pr.test.ts` (new);
  - updates to `overview.test.ts`, `machine-agents.test.ts`, `doctor.test.ts`, and the `afx
    status` tests that assert gate cells.

#### Deliverables

- [ ] The overlay, the PR-state cache, and the reordered build.
- [ ] Machine read, `afx status` and doctor changes, and the type changes.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] **S1:** a builder whose `pr` gate is tied to #N and requested shows the following when #N
      is merged (by list or by `pr-view`):
  - `blocked`, `blockedGate` and `blockedSince` are null, and `prReady` is false;
  - `pr.merged` is true and `pr.state` is `merged`;
  - `gatePrNote` is `PR #N merged`.

  Closed gives the same with `closed`. Both adopter shapes are covered: the approval recorded after
  the merge, and the base's stale file pulled in by a second branch. `MachineBuilderPr.merged` is
  true for a forge-merged PR whose `pr_history` has no `merged` flag (test 4b).
- [ ] **S2:**
  - when the read fails, the builder stays blocked, with
    `gatePrNote = 'PR state not checked: <reason>'`; this holds for unavailable,
    `rate-limited until T`, and no usable state;
  - `afx status` with Tower down and a successful read reports `PR #N merged`;
  - with Tower down and a failing read, it reports the not-checked note.
- [ ] **S3:**
  - #N in the open list or the recently-merged list costs 0 `pr-view` calls;
  - in neither, it costs one, and 0 on the next build;
  - a `merged` answer is never re-read;
  - an `open` answer from `pr-view` is not re-read, and becomes `merged` once the PR appears in
    the recently-merged list, with no extra call;
  - a failure is re-read only after `LIST_TTL_MS`, measured with the cache's injected clock;
  - `codev doctor`'s line states the bound.
- [ ] **S5:** in the overview, a legacy post-merge `verify-approval` stays blocked (the same
      timings as phase 2).

#### Test Plan

Unit tests on `OverviewCache` with an injected `now` and an injected reader that counts calls,
and fixture worktrees under a temporary `.builders/`. They follow the existing patterns in
`overview.test.ts` and `machine-agents.test.ts`. `afx status` is tested both with a stub Tower
client returning an overview and with no Tower. No real forge and no live Tower are used.

### Phase 5: Builder card and attention list show merged gates and follow-on PRs

**Dependencies**: Phase 4

#### Objective

The owner-facing views say `PR #N merged` instead of **Blocked**, and a follow-on PR appears as
its own row instead of vanishing.

#### Files to Create / Modify

- `packages/workspace-views/src/components/BuilderCard.tsx`:
  - a blocked card reads `Blocked: <label> — PR state not checked: <reason>` when
    `gatePrNote` says so;
  - an unblocked card that carries a merged or closed note shows `PR #N merged` / `PR #N closed`
    as its state text, in place of the phase.
- `packages/workspace-views/src/components/NeedsAttentionList.tsx`. The PR loop uses
  `prGatePr`, following the rule set out in the Executive Summary:
  - an open PR is an affiliated PR row (gate age) when a linked builder is `prReady` and its
    `prGatePr` is this PR, or is null (legacy);
  - an open PR whose linked builders' `pr` gates decide other PRs is listed on unaffiliated
    terms, when a review is outstanding and with the PR's own `createdAt`;
  - gate rows are unchanged; the overlay already cleared the stale gate.
- Tests:
  - `packages/workspace-views/src/__tests__/NeedsAttentionList.test.tsx` and
    `BuilderCard.test.tsx` gain cases;
  - `packages/codev/src/agent-farm/__tests__/e2e/spec-1229-merged-gate.test.ts` (new
    Playwright).

#### Deliverables

- [ ] Card label and attention-list rule.
- [ ] Unit tests, and one Playwright test.

#### Acceptance Criteria

- [ ] **S20:** a builder whose gate is tied to merged #1, with open #2 (`REVIEW_REQUIRED`) linked
      to the same issue, gives one PR row for #2 with #2's `createdAt`, and no row carrying #1's
      gate.
- [ ] **No regression for PRs still in review:**
  - a builder still in review (gate not requested, last `pr_history` = the open PR) gets no row;
  - a `prReady` builder's own PR still gets its gate-aged PR row.
- [ ] **S1 display:**
  - an unblocked builder with `gatePrNote: 'PR #1 merged'` shows that text on its card;
  - a blocked one with a not-checked note shows both parts.
- [ ] The Playwright test renders both cases in a browser against a throwaway Tower, with
      `/api/overview` mocked, and asserts the visible text.

#### Test Plan

- Component unit tests (vitest and jsdom, as the existing files do).
- The Playwright test uses `page.route('**/api/overview', …)` to serve a fixture overview, as
  `spec-1595-agent-state.test.ts` does. It runs against a throwaway Tower on `TOWER_TEST_PORT`,
  with `CODEV_TOWER_USAGE_HOME` set (`e2e/usage-home-env.ts`), never port 4100.
- It is run once, under the load rule (one heavy job at a time, `uptime` checked first).

### Phase 6: Head-bound merge task, merge presets, no post-merge records

**Dependencies**: Phases 1, 2

#### Objective

The merge takes exactly the head that carries porch's final record. `--merged` stops writing, and
a write after the merge says that it will not reach the base.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/merge-task.ts` (new). `buildMergeTask(workspaceRoot,
  worktreeRoot, state, protocol)` works as follows.
  - **PR.** The PR is the `pr` gate's `pr`, else the last `pr_history` entry. With none, the task
    tells the builder to record it with `porch done <id> --pr N --branch B` and run `porch next`
    again. There is no merge command.
  - **Local head.** `git rev-parse HEAD` must pass `isFullCommitId`.
  - **Pushed tip.** `git ls-remote <pushRemote> refs/heads/<branch>` (from `git-target.ts`), with
    a 15-second bound. A read failure gives no merge task, and says why.
  - **Forge head.** `readPrState(N)` supplies `headSha`. A forge state of `merged` returns
    `complete` with no task (contract 7). `closed` returns `complete` with "PR #N is closed
    without merge; nothing to merge". `not checked` hands the task marked `forge head not
    checked`.
  - **Disagreement.** If the local head differs from the pushed tip, the task says "push first"
    and names both. If the forge head differs from the local head, the task says the PR points at
    another head and names both. Either way, no merge command is given.
  - **The task.** It names N and S, and says to merge only on a `codev check pr N` `CLEAR` for
    head S. It gives `CODEV_PR_NUMBER=N CODEV_PR_HEAD_SHA=S <pr-merge command>`, "no squash",
    and the cleanup message `afx send architect "Project <id> complete. PR merged. Ready for
    cleanup."`.
  - **`pr-merge` disabled.** The task says the PR is complete for review, and that the project
    ends when the maintainers merge it. It also gives the message that tells the architect the
    same.
- `packages/codev/src/commands/porch/next.ts`. The terminal branch (~247-282) is reworked.
  - It hands `buildMergeTask` to every protocol that carries a PR: one whose phases declare a
    `pr` gate, or any project with a PR on record. The `hasVerifyPhase` early return is removed;
    phase 7 makes SPIR and ASPIR reach this point before the merge.
  - A protocol with no `pr` gate and no PR on record (EXPERIMENT, RESEARCH, or a MAINTAIN run
    that never recorded its PR) returns `complete` with no task. Its summary says that if the
    project opened a PR, it should record it with `porch done <id> --pr N --branch B` and run
    `porch next` for the merge task. That replaces today's wrong "merge the PR" task, with no
    nag task.
  - A disagreement returns `status: 'tasks'` with a single "Before the merge" task and "then run
    `porch next`".
- `packages/codev/scripts/forge/github/pr-merge.sh`. With `CODEV_PR_HEAD_SHA` set it runs
  `gh pr merge "$CODEV_PR_NUMBER" --merge --match-head-commit "$CODEV_PR_HEAD_SHA"`. Unset, it
  behaves as today.
- `packages/codev/scripts/forge/gitlab/pr-merge.sh`. The same with `--sha`.
- `packages/codev/scripts/forge/gitea/pr-merge.sh`. With the variable set, it uses `tea api` to
  POST `repos/<repo>/pulls/<N>/merge` with `{"Do":"merge","head_commit_id":S}`, sourcing
  `_lib.sh` for `gitea_repo`. Unset, it keeps `tea pulls merge`. It carries the same "UNVERIFIED
  against a live forge" note as its siblings. The `tea api` method and data flags are taken from
  tea's documentation, and that is recorded in the script.
- `packages/codev/src/commands/porch/index.ts`:
  - **`done --merged N`** writes nothing, exits 0, and prints that the merged state is read from
    the forge (S10). The CLI still parses the flag.
  - **The post-write notice (S11)** is a step in `writeStateAndCommit` (`state.ts`), after the
    push. It runs only when the project's merge-deciding gate has been requested: `pr`, or
    MAINTAIN's `maintain-complete`, which has no `pr` gate. It is a single `readPrState` with a
    5-second bound, made at most once per process. If the PR reads merged, it prints to **stderr**
    that the record stays on the branch and reaches the base only through `porch repair`. No
    answer means no notice, and the read never fails or delays the write past its bound.
  - `printHelp` drops `--merged` as a record and documents its no-op.
- Tests:
  - `packages/codev/src/commands/porch/__tests__/spec-1229-merge-task.test.ts` (new, real-repo
    harness and injected reader);
  - `packages/codev/src/commands/porch/__tests__/spec-1229-post-merge-notice.test.ts` (new);
  - `packages/codev/src/__tests__/spec-1229-pr-merge-presets.test.ts` (new);
  - updates to `done-verification.test.ts` (the `--merged` tests) and `next.test.ts` (the
    terminal task). The `{{pr_merge_command}}` substitution tests (`bugfix-1903-issue-forge`,
    `bugfix-1455-pr-create-prompt`) are unaffected, because the substitution does not change.

#### Deliverables

- [ ] `merge-task.ts`, the terminal branch, the three presets, the `--merged` no-op, the notice.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] **S6, rest:**
  - a protocol with a `pr` gate and no PR on record gets no merge command; the `--pr`
    instruction is given as a task instead;
  - EXPERIMENT and RESEARCH at their terminal phase return `complete`, with no task and the
    one-line summary note.
- [ ] **S7 (real git):**
  - with the local head equal to the pushed tip equal to the forge head, the task names N and S,
    `CLEAR`, and both variables;
  - an unpushed local commit gives no merge command, "push first", and both SHAs;
  - a forge head that differs gives no merge command, and both SHAs named;
  - an unreadable `pr-view` hands the task with `forge head not checked`;
  - with `pr-merge` set to null in config, the maintainer wording is used.
- [ ] **S8:**
  - the GitHub preset, run with a recording stub `gh` on PATH, passes `--match-head-commit <S>`
    only when the variable is set;
  - GitLab passes `--sha`, and Gitea POSTs `head_commit_id`, through stub `glab` and `tea`;
  - the real `gh pr merge --help` lists `--match-head-commit` (skipped when `gh` is absent);
  - a head that is not a full commit id is never handed, since `buildMergeTask` refuses it.
- [ ] **S10:** `porch done <id> --merged N` exits 0, `status.yaml` is byte-identical, and no
      commit is made.
- [ ] **S11 (real git):**
  - a write after the injected reader says merged lands on the branch, and stderr carries the
    notice;
  - a reader that hangs past the bound gives a completed write and no notice (test 9a);
  - before the `pr` gate is requested, the reader is not called.
- [ ] **Contract 7:** `porch next` at `verified` with the PR read as merged returns `complete` and
      no task.

#### Test Plan

- Real git through the phase 1 harness: a bare remote, pushed and unpushed commits.
- The forge head comes from the injected reader. The presets run under recording stubs, which
  are POSIX `sh`, skipped on Windows as the `codev check` stub tests are.
- Spec test scenarios 8, 9, 9a, 10, 12 and 13.

### Phase 7: SPIR/ASPIR verify before the merge: porch verify --ask, done, approve, status

**Dependencies**: Phases 1, 2, 6

#### Objective

SPIR and ASPIR verify on the PR's head before the merge. The human's `verify-approval` is asked
only on the architect's request, recorded with `porch verify --ask`. Nothing can mark it
approved once the skip has been recorded.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/index.ts`:
  - **`verify` CLI.**
    - `--ask "<reason>"` writes `context.verify_ask_reason` and commits
      `chore(porch): <id> verify asked: <reason>`, which `writeStateAndCommit` pushes.
    - It is accepted in any phase until verify's outcome is written.
    - It is refused in these cases: an empty reason; a protocol with no `verify` phase; once the
      phase is `verified`, where the refusal names the recorded outcome (`skipped: <reason>` or
      `approved at T`) and `porch rollback <id> verify`.
    - `--ask` and `--skip` are mutually exclusive. `--skip` still requires the `verify` phase,
      and its message drops "The PR must be merged first".
  - **`done()` in a protocol's `verify` phase.**
    - With no `verify_ask_reason` and `verify-approval` never requested, it writes
      `phase: verified` and `context.verify_skip_reason: "not requested"` in one write (commit
      `chore(porch): <id> verify not requested; protocol complete`), and tells the builder to run
      `porch next` for the merge task. The gate is not touched.
    - With an ask, or a gate already requested (legacy), it requests or keeps
      `verify-approval` through `requestGate`, which stamps `pr: N`.
  - **`approve()` for `verify-approval`.**
    - **Refused when the project is already `verified` or `complete`.** The refusal names the
      recorded outcome (`skipped: not requested`, `skipped: <reason>` or `approved at T`) and
      `porch rollback <id> verify`, and writes nothing. Today `approve()` has no terminal-phase
      guard (`index.ts` ~856-872 only auto-creates a missing gate, and ~869 only stops on
      "already approved"). Without this guard, a late approval would mark the gate approved after
      a "not requested" skip, which contract 6 rules out.
    - Otherwise it still advances to `verified` (`advanceProtocolPhase`). Its output now says to
      run `porch next` for the merge task, and the "may not be merged back to main" comment
      (~950-954) is removed.
  - **`status()`.** For protocols with a `verify` phase it prints one verify line:
    `verify: asked — <reason>`, or `verify: not asked (recorded as skipped when verify
    completes)`, or after completion `approved at T` / `skipped: <reason>`. `--json` gains the
    same line as `verify`, additively.
- `packages/codev/src/commands/porch/next.ts`. `handleOncePhase`'s verify task becomes the
  pre-merge task (S9c):
  - the PR is approved and not merged;
  - show the PR's head running (`afx dev` on this worktree, or install the head: whatever runs
    this change);
  - write what was run and seen in the thread, commit and push it;
  - then run `porch done <id>`;
  - the verify line (asked or not asked), and `porch verify <id> --skip "<reason>"` on the
    human's word when asked.

  `next()` itself needs no change: `pr` approval leads to `verify`, `verify` leads to
  `verified`, and the terminal branch hands the merge task (phase 6).
- `codev/protocols/{spir,aspir}/protocol.json` and the same files under `codev-skeleton/`. The
  `verify` phase description becomes "Pre-merge verification on the PR's head; the human's
  verify-approval only when asked (porch verify --ask)". The machine shape does not change.
- `packages/codev/src/commands/porch/__tests__/spec-1229-verify-ask.test.ts` (new). It uses the
  real-repo harness for the commit assertions and the injected reader for the forge.
  `next.test.ts` gets updated verify-task assertions.

#### Deliverables

- [ ] `porch verify --ask`, the `done` and `approve` changes, the status verify line, the new
      verify task.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] **S9a:**
  - `--ask` in `implement` and in `verify` is recorded, committed and pushed (one commit, real
    git), and shown by `porch status`;
  - an empty reason is refused;
  - the ask is refused on a BUGFIX project;
  - on a `verified` project it is refused, naming `not requested`;
  - after `porch rollback <id> verify` it is accepted.
- [ ] **S9b (real git):**
  - with no ask, `porch done` in `verify` makes one commit that holds `phase: verified` and
    `verify_skip_reason: "not requested"`, and `verify-approval` keeps no `requested_at` and no
    approval;
  - a later `porch approve <id> verify-approval --a-human-explicitly-approved-this` is refused,
    naming `skipped: not requested` and the rollback, with the file byte-identical and no
    commit;
  - with an ask, `verify-approval` is requested with `pr: N`, and `porch next` returns
    `gate_pending`;
  - a legacy project with `verify-approval` already requested and no ask keeps waiting; it is not
    auto-skipped.
- [ ] **S9c:** the verify task text says to show the PR's head running and to write what was run
      and seen in the thread before `porch done`, whether asked or not.

#### Test Plan

Unit tests for the refusals and the text, and real git through the phase 1 harness for the
commit-count and byte-identity assertions (spec test scenario 11a).

### Phase 8: Fake forge and the six-protocol scratch-repository end-to-end

**Dependencies**: Phases 1, 2, 6, 7

#### Objective

Prove that every PR-carrying protocol leaves the base terminal at the merge, with no commit after
it, through the real porch commands, real git and a forge reached only through concept commands.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/__tests__/helpers/scratch-forge.ts` (new). A fake forge for
  the real-repo harness, made of `sh` scripts named in the scratch repository's
  `.codev/config.json` `forge` section, with PR state in a JSON file:
  - `pr-view` returns `state`, `mergedAt` and `headRefOid`, read from the bare remote's branch
    ref;
  - `pr-merge` merges the named head into the bare base with `git merge --no-ff` in a temporary
    clone, and refuses when `CODEV_PR_HEAD_SHA` differs from the branch tip;
  - `pr-list`, `recently-merged` and `pr-search` return the JSON file's views;
  - `pr-create` records a new PR in the JSON file and echoes its environment, so that phase 10's
    printed command can be executed.

  The config also sets `porch.consultation` to `none` for every protocol, and `porch.checks`
  overrides that make each phase check a `true` command (or a real file test where the check is
  about an artifact the fixture writes). It is reused by phases 9 and 10.
- `packages/codev/src/commands/porch/__tests__/spec-1229-scratch-e2e.test.ts` (new).

#### Deliverables

- [ ] The fake forge, and the six-protocol end-to-end test.

#### Acceptance Criteria

- [ ] **S9 (real git, fake forge):**
  - BUGFIX, AIR, PIR and MAINTAIN each run from their PR phase to the merge, with their last
    gate approved;
  - SPIR and ASPIR each run twice, with no ask and with `porch verify --ask`;
  - after each merge, the **bare base's** `status.yaml` reads `phase: verified`. Without the ask
    it also has `verify_skip_reason: "not requested"` and `verify-approval` untouched. With the
    ask it has `verify_ask_reason` and `verify-approval` approved;
  - in every run, the branch tip equals the merged head, so there is no commit after the merge;
  - a push made after porch's head makes the fake forge refuse the merge.

#### Test Plan

- Real git and the fake forge in scratch repositories (spec test scenario 11).
- Each protocol starts at its PR-carrying phase. Earlier phases use pre-approved artifacts (front
  matter) or a seeded `status.yaml`, so the run exercises exactly the ordering under test.
- POSIX only, since the fake forge is `sh`. Per-test timeouts are raised for the real git calls.
- The suite runs as a single file under the load rule.

### Phase 9: porch repair dry run: scope, PR matching, sources, listing

**Dependencies**: Phases 1, 2, 3, 8 (the fake forge)

#### Objective

List, without changing anything, every stranded project, its PR, the forge's merged time, the
source of its repair and the proposed result. Never invent or skip a human decision.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/repair.ts` (new). `planRepair(workspaceRoot)` returns the
  listing; this phase prints it, and phase 10 applies it.
  - **Scope.** Every `codev/projects/*/status.yaml` in the checkout whose phase is not terminal.
    - **The PR comes from the file** (`gatePrNumber` for the `pr` gate, else the last
      `pr_history` entry).
    - **Else from the forge, in two steps.** First, one `recently-merged` call with no since-date,
      indexed by `headRefName`, matching `builder/<protocol>-<id>` exactly or the prefix
      `builder/<protocol>-<id>-`. Then, for projects still unmatched, `pr-search` with
      `head:builder/<protocol>-<id>` (the GitHub provider only, where the `head:` qualifier is
      known). Results are filtered on the client by the same exact-or-prefix rule and to merged
      state.
    - **Exactly one match counts.**
    - **Each candidate PR** is confirmed with one `pr-view` (state, `mergedAt`, `headRefOid`,
      `headRefName`).
  - **Forge budget.**
    - `pr-view` runs four at a time, each bounded to 10 seconds.
    - `pr-search` runs one at a time (GitHub's search API allows about 30 requests a minute),
      each bounded to 10 seconds.
    - A rate-limited or failed call never fails the run. That project is listed "left alone:
      forge read failure (<reason>)". After the first rate-limit answer, the remaining searches
      are skipped and listed the same way, so the dry run does not walk into GitHub's secondary
      limits.
    - The calls are at most 1 `recently-merged`, plus one `pr-view` per candidate PR, plus one
      `pr-search` per project matched by neither the file nor the list. The listing ends with
      the counts actually made.
    - On this repository: the spec's audit found about 200 non-terminal projects, so at most
      about 200 `pr-view` calls and fewer `pr-search` calls (the `recently-merged` list, at
      `--limit 1000`, covers most of them).
  - **Left alone, and listed with the reason:**
    - an open, or closed and unmerged, PR;
    - no PR found;
    - several candidates;
    - a failed read;
    - a project with a live worktree. That is a `git worktree list --porcelain` entry checked out
      on the PR's head branch, or one holding `codev/projects/<dir>`.
  - **Source (1), the branch record.** The candidate commits are:
    - every local `refs/remotes/*/<headRefName>`;
    - every remote's live tip from `git ls-remote <remote> refs/heads/<headRefName>`, with its
      objects fetched by `git fetch --refmap= --no-write-fetch-head <remote>
      refs/heads/<headRefName>`. This moves no ref and writes no `FETCH_HEAD`, which reconciles
      the spec's "after a fetch" (contract 9) with "no ref moved" (S14).

    Only commits that descend from the merged head count (`git merge-base --is-ancestor`). The
    newest by committer date is used. Its `status.yaml` must parse, carry the same `id` and
    `protocol`, and be at a phase no earlier than the base copy's (by protocol phase order, with
    `verified` and `complete` last). Such a record is restored byte for byte (`git show
    <sha>:<path>`), open asks included. A record that fails a check leaves the project alone.
  - **Source (2), only when (1) finds no record:** a synthesised record. It loads the base copy,
    sets `phase: verified` and `context.repair: "PR #N merged <time>; no later record found
    (porch repair)"`, and dumps it with porch's YAML options. It does **not** go through
    `writeState`, so `updated_at`, the gates, the approvals and `verify_skip_reason` are left
    untouched.
- `packages/codev/src/commands/porch/index.ts`: the `repair` CLI case and help. It is not added to
  `MUTATING_COMMANDS`, because nothing reaches Tower before a human merges the PR.
- `packages/codev/src/commands/porch/__tests__/spec-1229-repair.test.ts` (new): the dry-run
  cases.

#### Deliverables

- [ ] `planRepair`, the dry-run listing and its CLI, the tests.
- [ ] A dry run on this repository, recorded in the thread with its call counts.

#### Acceptance Criteria

- [ ] **S14, on fixtures (test 16).** Each of these is listed with the right outcome, and
      `git status` and `git for-each-ref` are unchanged afterwards:
  - a branch record on `origin`, restored byte for byte;
  - a branch record on a second remote only, restored;
  - a branch record that fails validation, left alone;
  - a restored record that holds an open post-merge verify ask, restored as it is, which then
    shows as waiting in `porch pending`;
  - no branch, synthesised (only `phase` and `context.repair` differ, compared as parsed objects);
  - an open PR, and a closed unmerged PR;
  - no PR found, and two candidates;
  - a live worktree;
  - a forge read failure;
  - a rate-limited `pr-search`, after which the later searches are skipped and listed as left
    alone.
- [ ] **S14, on this repository (test 17).** A dry run from this worktree lists the stranded
      projects, with refs snapshotted before and after (`git for-each-ref`) and identical, and a
      clean `git status`.

#### Test Plan

- Real git with two bare remotes and the fake forge of phase 8.
- The this-repository dry run uses the real forge, read-only, once, under the load rule. It is
  run from this worktree and reported in the thread with its counts.

### Phase 10: porch repair --apply: guarded commit, push, printed pr-create

**Dependencies**: Phase 9

#### Objective

Turn the listing into one reviewed records PR: a commit on a dedicated branch, pushed, and the
command a human runs to open the PR.

#### Files to Create / Modify

- `packages/codev/src/commands/porch/repair.ts`: `applyRepair`.
  - It refuses unless all of the following hold:
    - `resolveWriteTarget` accepts the branch, so it is not the base and not detached;
    - `git status --porcelain` is empty;
    - `git rev-list --count <baseTip>..HEAD` is 0, where `<baseTip>` is read by `ls-remote` of
      the base from the remote whose HEAD records it, and fetched without moving a ref.
  - It then writes only the listed files, `git add`s each by path, and commits once
    (`chore(porch): repair <n> stranded project records`).
  - It pushes to the push remote, with the same `-u` rule as `writeStateAndCommit`.
  - It prints the `pr-create` command with `CODEV_PR_TITLE`, `CODEV_PR_BODY` (the listing) and
    `CODEV_PR_HEAD` set. Each value is single-quoted with `shellEscapeSingleQuote`
    (`lib/shell-quote.ts`), so the multi-line body and any quote in a title stay literal, with
    no interpolation.
  - A failed push leaves the commit and prints the `git push` that retries it.
- `packages/codev/src/commands/porch/index.ts`: `repair --apply`.
- `packages/codev/src/commands/porch/__tests__/spec-1229-repair.test.ts`: the apply cases.

#### Deliverables

- [ ] `applyRepair`, its CLI flag, the tests.

#### Acceptance Criteria

- [ ] **S15 (real git):**
  - `--apply` is refused on the base, on a dirty tree, and on a branch with its own commit;
  - on a fresh branch cut from the base, only the listed `status.yaml` files change, in one
    commit, the branch is pushed and the `pr-create` command is printed;
  - a failed push leaves the commit and prints the retry.
- [ ] **Quoting.** The printed command, run by `sh` against the fake forge's `pr-create`, receives
      the title, the multi-line body (which includes a `'`, a `$` and a backtick) and the head
      branch byte for byte.
- [ ] **S16 (fixture end to end).** After `--apply`, the printed command run, a fake merge of the
      repair branch into the bare base, and a fresh clone, `porch pending` lists only the live
      asks: the restored legacy verify ask, and a genuinely open gate.

#### Test Plan

- Real git with two bare remotes and the fake forge of phase 8. POSIX only.
- The actual repair PR for this repository is a human act after this feature merges. The review
  says so, and does not count it as done.

### Phase 11: Merge-last text in both trees, roles, prompts and skills

**Dependencies**: Phases 6, 7, 9, 10 (the text describes their behaviour)

#### Objective

The framework text carries the ordering, identically in both trees, through the resolver. No text
tells anyone to merge before porch's merge task, or to record a merge.

#### Files to Create / Modify

- **The partial.** `codev/protocols/merge-last.md` and `codev-skeleton/protocols/merge-last.md`
  (new, byte-identical) hold the "Merge last" paragraph of contract 10:
  - record the approval with `porch approve`;
  - `porch next` writes the final record and pushes it;
  - wait for `codev check pr` `CLEAR` on that head;
  - merge exactly the head porch names;
  - the thread's last entry goes in before the merge;
  - after the merge, porch records nothing that reaches the base.

  It is included with `{{> protocols/merge-last.md}}` in the `protocol.md` of BUGFIX, AIR, PIR,
  SPIR, ASPIR and MAINTAIN in both trees. That makes it one source, and identical by
  construction. It is resolved at spawn by `resolveCodevIncludes`, so no agent is told to read a
  path.
- **Protocol text, both trees.**
  - `{bugfix,air}/prompts/pr.md`, `{pir,spir,aspir,maintain}/prompts/review.md` and every
    protocol's `builder-prompt.md`: the merge step follows porch's merge task.
  - The PIR review prompt's `--merged` step (step 9, "Don't skip … `--merged`") is removed.
  - BUGFIX's `protocol.md` line 47 says to merge with the command porch's task gives.
  - SPIR and ASPIR's `builder-prompt.md` "Verify Phase" sections become contract 6: the head is
    shown running every time and written in the thread; the human's verify is asked only when the
    architect asks (`porch verify --ask`). Their protocol text has no "after the merge" verify.
- **`roles/builder.md`, both trees.**
  - All protocols report "Project <id> complete. PR merged. Ready for cleanup.". The "Entering
    verify" and "Verified" rows and the "SPIR and ASPIR merge inside their verify phase"
    paragraph are replaced by the contract 6 paragraph.
  - The PRs section drops `porch done <id> --merged <N>`.
  - It adds the follow-on PR rule (contract 11) and #2167.
- **`roles/architect.md`, both trees.**
  - The architect relays the human's approval, and the builder merges the head porch names, so
    there is no "tell the builder to merge" before porch.
  - Contract 6's ask: send the builder the ask with a reason, and the builder records it.
  - The architect's note on **when** to ask, in one sentence: "Ask for the human's verify when
    the change's real test is the human's own use of it: something they see or operate."
  - The follow-on PR rule and #2167.
- **Templates and skills.**
  - `templates/lifecycle.md`, both trees: `verify-approval` is no longer "post-merge
    validation".
  - The porch skill (`.claude/skills/porch/SKILL.md`, `.codex/skills/porch/SKILL.md` and their
    `codev-skeleton/` copies): `repair`, `verify --ask`, and the `--merged` no-op.
  - Then `pnpm --filter @cluesmith/codev generate-skill-hashes`
    (`packages/codev/src/lib/shipped-skill-hashes.ts`).
- **Repo-wide grep.** Before the phase closes, a repository-wide grep in both trees and the root
  docs (`--merged`, "please merge", "Entering verify", "post-merge", "after merging", "Step 1:
  Merge") finds any remaining file. Each hit is changed or recorded as intentional (for example,
  historical specs).
- **Tests.**
  - `packages/codev/src/__tests__/bugfix-1902-prompt-sweep.test.ts`: its "Entering verify"
    assertion is replaced by the new rule (every protocol's ready-for-cleanup line follows the
    merge).
  - `packages/codev/src/__tests__/spec-1229-merge-last-text.test.ts` (new), test 19.

#### Deliverables

- [ ] The partial, and the text, role, template and skill edits in both trees. The skill hashes
      are regenerated.
- [ ] The text check test.

#### Acceptance Criteria

- [ ] **S17:**
  - the partial is byte-identical in both trees, and each of the six `protocol.md` in both trees
    includes it;
  - rendered through `resolveCodevIncludes`, each contains the paragraph;
  - no file under either tree's `protocols/` or `roles/` names `porch done --merged`, or says
    "please merge" or "merge the PR" before porch's merge task;
  - SPIR's and ASPIR's rendered text in both trees states contract 6 and contains no "after the
    merge" verify;
  - no framework file says "read `codev/protocols/`".
- [ ] **S18:** both trees' `roles/builder.md` and `roles/architect.md` state the follow-on rule
      and name #2167. `roles/architect.md` carries the when-to-ask sentence.
- [ ] **S19:** the whole unit suite passes, through porch's check.

#### Test Plan

The text test reads the files in both trees and renders the includes. The existing doc tests
(`bugfix-1902-prompt-sweep`, the protocol drift audit, and the shipped-skill-hash check) must
pass after the regeneration.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The base guard refuses porch writes in checkouts without `origin/HEAD` (`git init` + `remote add`, some CI) | Low | Medium | The refusal prints the offline and online fixes. `git clone` sets it, and the phase 1 test checks the message. A checkout with no remote at all gets its own message. |
| The VITEST opt-in hides a real-IO bug in suites that do not set it | Medium | Medium | Every criterion about git or forge effects is tested with the opt-in set (S9, S11, S12, S13, S15). The other suites never claim git effects. |
| Overview build latency from a first `pr-view` | Low | Low | It happens only for a gate PR outside both lists, once per Tower run. It is single-flight and limiter-bounded, and a failure is cached for a list period. |
| The attention-list rule regresses #927 (PRs under CMAP appear) | Medium | Medium | The narrow reading of contract 11 (Executive Summary). A unit test asserts that a mid-review PR gets no row. |
| A legacy SPIR project mid-verify at upgrade gets its verify auto-skipped | Low | Medium | A `verify-approval` already requested is kept waiting. Only a never-requested verify is recorded `not requested`, which is the owner's ruling. |
| GitLab and Gitea head-binding unverified live | Medium | Low | The same "UNVERIFIED" note as the sibling scripts. Script-text tests under stubs. Without the variable, behaviour is unchanged. |
| `porch repair` ties a project to the wrong PR | Low | Medium | Exactly one exact or prefix match counts; anything else is listed and left alone. The output is reviewed in a human-opened PR. |
| `porch pending` slows on a main checkout (about 21 reads) | Medium | Low | Four reads at a time, each bounded to 10 seconds, and a 30-second deadline for the whole pass. Only gates that survive the file filter and carry a PR are read. |
| `porch repair` walks into GitHub's search limits on this repository | Medium | Low | `pr-search` runs one at a time, only for projects the file and the merged list both miss. The first rate-limit answer stops the remaining searches, and those projects are listed as left alone. |
| A late `porch approve … verify-approval` marks a skipped verify approved | Low | Medium | `approve()` refuses `verify-approval` on a `verified` or `complete` project and names the rollback (phase 7). |
| A post-write forge read delays porch commands | Low | Low | It happens only after the merge gate is requested, at most once per process, bounded to 5 seconds, and never fails the write. |

## Build, Packaging, CI and Measurement

- **Build.** New sources under `packages/codev/src/lib/` and `commands/porch/` are compiled by
  `tsc`. The `@cluesmith/codev-types` changes are additive, and the `pnpm build` filter
  (`@cluesmith/codev^...`) already builds types first. The forge preset scripts and the new
  `protocols/merge-last.md` partial ship through the existing bundled skeleton and scripts. There
  are no new dependencies and no lockfile change.
- **CI.**
  - The real-git tests need only `git`, which CI has.
  - The fake-forge and preset-stub tests are POSIX `sh` and skip on Windows, as the existing
    `codev check` stub tests do.
  - The base guard and push-remote tests are git-only and run on Windows too. The Windows
    workflow is dispatched once on the branch (`gh workflow run windows.yml --ref
    builder/spir-1229 -f purpose='porch state writes: base guard and push remote' -f
    suites=true`), and the run is linked in the PR.
- **Measurement.** Forge calls only: S3's call-count tests, `codev doctor`'s stated bound, and
  the call counts `porch repair`'s dry run prints. The guard's added git calls per write are not
  timed; the spec asks for no number there.
- **Load rule.** Before any full suite, e2e or build, `uptime` is checked. If the 1-minute load is
  above 18, wait and re-check. Only one heavy job runs at a time, and single test files are
  preferred. The full suite is left to porch's check and CI.

## Atomicity and Restart

- **`writeStateAndCommit`.** With git IO on, the guard runs before any write. A refusal leaves
  the file and git untouched. A failed push leaves the commit local and throws, as today; the next write pushes
  both.
- **The verify skip** (`phase` plus `verify_skip_reason`) is one write and one commit. The ask is
  one write and one commit.
- **The repair** is one commit. A failed push keeps it and prints the retry.
- **Tower's PR-state cache** is memory only. After a restart, the next build reads again, within
  the S3 bound.

## Documentation Updates

- **Phase 11:** the framework text, roles, templates and skills.
- **The review phase:**
  - `codev/resources/arch.md` gets porch's state-flow section (records reach the base through the
    PR, readers ask the forge for merged and closed, the base guard and push remote, `porch
    repair`), plus the overview's PR-state cache and budget.
  - `codev/resources/lessons-learned.md` gets the lesson "an ephemeral branch is not durable
    storage for facts that arrive after it merges".
  - Whether either belongs in a hot tier is decided there, by the `update-arch-docs` skill.
- **`codev/resources/workflow-reference.md`** (our instance) is checked for SPIR's post-merge
  verify wording.
