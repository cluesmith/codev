# Specification: Porch's Records Reach the Base Through the PR; Merged Work Never Shows as Waiting

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
Current code locations appear only as evidence of today's behaviour.
-->

## Problem Statement

**The owner is told work is waiting on him when it is not.** On 2026-12-10 the Builders panel
and `afx status` in an adopter's workspace showed three bugfix builders as **Blocked: PR review**,
each hours old, for pull requests that had already merged on his word. Nothing was waiting on
him. The panel is where a person looks to see what needs them; false "blocked on you" rows
beside true ones teach them not to trust it. The same falsehood shows in `porch pending` from a
`main` checkout of this repository today: **42 gates "pending approval"**, the oldest from
2026-04-15, essentially all of them on PRs merged long ago. An adopter with 7 architects counted
147; a real `verify-approval` sat unseen among them for five days.

The cause is one design gap: **porch stores records on the builder's branch, and some of those
records are written after the merge.** A record written after the merge never reaches the base
branch, so every reader of the base's `status.yaml` sees the project frozen at a gate. The
shapes, in the order an owner meets them:

1. **The approval lands after the merge.** The builder merges on the human's word and only then
   runs `porch approve <id> pr`. The approval commit lands on the merged branch; the base reads
   `pr: pending` for ever.
2. **A second PR in the same project brings the stale file back.** The builder cuts a follow-on
   branch from the base; the checkout puts the base's stale `status.yaml` into the builder's own
   folder, which the panel and `afx status` read. A gate nobody waits at appears, with the first
   PR's age. And the second PR has no gate of its own, so when it truly waits, the gate shown is
   the first one's.
3. **The final record lands after the merge.** BUGFIX, AIR, PIR and MAINTAIN write
   `protocol complete` on `porch next` after approval; a merge done out of band beats it.
4. **Some records are post-merge by design.** `porch done --merged` records a fact that only
   exists after the merge. SPIR and ASPIR merge as *step 1 of* their `verify` phase, so the
   `verify-approval` request, the human's approval and `protocol complete` all happen after the
   merge, every time.

Who is affected: the human (false asks in the panel, `afx status`, `porch pending`, VS Code);
architects (a gate queue that is mostly noise, hand-made "records" PRs); builders (instructions
that race porch); anyone reading `status.yaml` on the base as the project's history (59% of it
wrong in the issue's July audit); fork contributors, for whom porch's state push does not work at
all.

## Current State

### How records move today

- Every porch state change calls `writeStateAndCommit`
  (`packages/codev/src/commands/porch/state.ts:188-220`): write `status.yaml`, commit it, and
  `git push -u origin HEAD` — always `origin`, always the current branch of whichever checkout
  porch runs in. Spec 653 assumed *"When the branch merges, status.yaml lands on main
  naturally."* That holds before the merge and fails after it.
- **BUGFIX / AIR / PIR / MAINTAIN.** After the last gate is approved, `porch next` writes
  `protocol complete`, pushes it, and only then hands a merge task (`next.ts:247-282`, 359-368).
  The ordering is safe when followed. It is not enforced: the merge task names no PR and no head,
  and nothing stops a merge before the record exists.
- **SPIR / ASPIR.** The `verify` phase's task is *"Step 1: Merge the PR. Step 2: Verify"*
  (`next.ts:985-1006`). Everything after — `verify-approval` requested, approved (by
  `porch approve`, which also auto-advances: `index.ts:850-962`), `protocol complete` — is after
  the merge. The code says so: *"The 'verified' state is committed to the builder branch, which
  may not be merged back to main … tracked as future work per spec 653"* (`index.ts:950-954`).
- **`porch done --merged N`** (`index.ts:447-455`) copies the forge's merged fact into
  `pr_history[].merged`. It can only run after the merge, so on the base it is almost never set.
- **The approval itself** reaches the builder as the architect's relay; builders who merge first
  and approve second (shape 1 above) strand the approval too.

### What the readers read

| Reader | Reads | Decides "waiting" by |
|---|---|---|
| Builders panel, VS Code tree/toast, dashboard Needs Attention (`/api/overview`) | the builder's own worktree `status.yaml` | any gate `pending` with `requested_at` (`overview.ts:359-416`); `prReady` also needs the file's `merged` to be false (`overview.ts:470-472`) |
| `afx status` | same file, same discovery (`agent-farm/commands/status.ts:116-136`) | same |
| `porch pending` | builder worktrees first, then the root copy (`state.ts:328-366`) | `pending` + `requested_at`, minus file-only stale rules: project finished, phase moved past the gate, or a `pr` gate whose last `pr_history` entry says `merged` (#1759, `index.ts:1285-1300`) |
| `porch status <id>` | the same lookup | the file only |

None of them asks the forge. The forge already holds the deciding fact — the PR is open, merged
or closed — and the overview already fetches it: the open-PR list (`pr-list`, 3-minute cache) and
the recently-merged list with head branches (`recently-merged`, 10-minute cache), inside the
overview's forge budget (Spec 1647).

### Measured on this repository (branch base `1d22c8675`, 2026-12-09)

419 projects in `codev/projects/`. `porch pending` lists **42** gates; **21** of them carry no PR
number anywhere in the file (the builder never ran `porch done --pr`), so nothing in the file can
tie them to their PR. By protocol, how the base's file ends for the projects in the four
PR-carrying shapes (`hist` = the last `pr_history` entry):

| Protocol (projects) | Final record reached base | Stuck at the `pr`/`review` phase | `merged` recorded |
|---|---|---|---|
| BUGFIX (154) | 72 `verified` (+3 legacy `complete`) | 74 | 8 |
| AIR (66) | 27 | 38 | 3 |
| PIR (129) | 76 | 52 | 9 |
| SPIR / ASPIR (55, incl. 3 legacy `spider`) | 9 `verified` (+4 legacy `complete`) | 31 at `review`, 6 at `verify` | 8 |

The rest are genuinely early (a few in-flight or abandoned projects, this one included).

Since 2026-10-15, with this repository's habit of approving before merging, the `pr` approval
reaches the base every time — but 11 of 42 BUGFIX and 9 of 24 AIR projects still stop at `pr`
(shape 3), and **every** SPIR/ASPIR project that reached `verified` on the base (6) got there
through a hand-made records PR. There are about twenty such PRs — "Post-merge porch state and
thread" (#2046, #2019, #1983, #1981, #1979, #1822, …), "records: post-merge porch bookkeeping"
(#1587, #1579, #1601, #1580, #1572, …), and #1228, which restored 1210's verify approval byte
for byte.

### What has already moved since the issue was filed

- `porch pending` hides file-evidently stale records (#1759) — which is why it shows 42, not 140.
- `afx cleanup` never deletes the remote branch (Spec 1448), so stranded records survive on
  `origin/<builder-branch>` unless the forge deletes head branches on merge.
- `codev check pr` reads CI on the code commit beneath porch-only commits (Spec 1951), and CI
  skips jobs on `status.yaml`-only pushes (#2073), so a porch commit on a PR's head is cheap.

### Two hazards in today's code

- **Porch can push to the base branch.** Run from the main checkout for a project with no
  worktree (cleaned up, or never had one), `findStatusPath` returns the root copy and
  `writeStateAndCommit` commits on `main` and pushes it. Nothing prevents it.
- **Forks cannot push state.** `push -u origin HEAD` is hard-coded; in a fork workspace `origin`
  is the unpushable upstream, every transition throws, and workspaces patch it by rewriting
  `origin`'s push URL by hand (issue comment, 2026-07-23).

## Desired State

**Principle: nothing a merge needs is written after it.** Every record porch keeps rides in the
PR that the merge carries to the base. A fact that exists only after the merge — merged, closed,
deployed — is the forge's, read when needed and never copied into `status.yaml`. Readers treat
the file as porch's record of *decisions* and the forge as the truth about the PR.

What the owner and every reader see:

1. **A merged or closed PR's gate is never shown as waiting on a human.** The panel, VS Code,
   the dashboard, `afx status`, `porch pending` and `porch status` read the gate's PR state from
   the forge. Open → the ask is shown, as today. Merged or closed → the gate is not waiting; the
   builder shows **PR #N merged** (or **closed**), not **Blocked**. Not readable (forge down,
   rate-limited, an answer with no usable state) → the ask is shown with **PR state not checked:
   <reason>**. Nothing is hidden on missing evidence, and nothing is guessed.
2. **The ordering is the default and porch enforces the parts it can:** the human's approval is
   recorded with `porch approve` → `porch next` writes the final record and pushes it → the
   checks run on that head → the merge takes **exactly that head**. Porch's merge task names the
   PR and the head SHA, and the forge presets refuse to merge any other head.
3. **SPIR and ASPIR verify before the merge, and ask the human only on request** (the owner's
   ruling main-190, "default-skip", 2026-12-10 01:56:24 UTC). The `verify` phase is the builder
   showing the PR's head running, every time; the human's `verify-approval` is asked only when the
   architect asks for it, and otherwise porch records the skip as `not requested`. The merge comes
   last — the same terminal shape as every other protocol. After the merge, whether the change
   reached its environment is read from the forge by `codev check deploy`, never recorded.
4. **A merge that overtakes porch is survivable, not silent.** Records porch writes after its
   project's PR merged still land on the builder's branch (the builder's own loop needs them), and
   every such command says the record will not reach the base. Readers never depend on them.
5. **Porch never commits on the base branch**, and it pushes a builder's branch to the remote git
   would push that branch to (so forks work without hand surgery).
6. **What is already stranded is repaired once, by a human, through a PR**: `porch repair` lists
   every stranded project (dry-run by default) and, with `--apply`, commits the repaired files on
   a dedicated branch, pushes it and prints the command that opens one records PR. It never
   writes to the base, never rewrites silently, and never invents or skips a human decision.
7. **The protocol text carries the ordering**, identically in both trees, in the text porch and
   `afx spawn` already deliver (each protocol's `protocol.md`, inlined at spawn, and its phase
   prompts), and the roles stop telling anyone to "merge" before porch has spoken.
8. **A follow-on PR in a finished project** has a stated rule now — it shows as the open PR it
   is, never under an earlier gate — and its own gate later (#2167).

**On the base, before the repair PR merges.** `porch pending` from a checkout of the base hides
every stranded gate whose PR is on record and reads merged or closed (about half of today's 42),
counting them in its hidden line, and lists the rest as
`pr … (no PR on record; porch repair checks it)`. `porch status <id>` for a stranded project
shows the file's phase and gate, then `PR #N merged <time> on the forge — this file stops before
the merge; porch repair lists its repair`, and no gate as waiting. After the repair PR merges,
the base's files are terminal and neither command needs the forge to say so.

## Success Criteria

The surfaces (owner-facing):

- [ ] **S1.** For a builder whose `status.yaml` holds a pending, requested gate tied to PR N, the
  overview (`/api/overview`: Builders panel, VS Code, dashboard) and `afx status` do not report
  it blocked when the forge read succeeded and says N is merged or closed; they report
  `PR #N merged` / `PR #N closed`. Covers both adopter shapes (approval after merge; stale file
  pulled by a second branch). The overview's `pr.merged` and the machine read's
  `MachineBuilderPr.merged` say what the forge says, not what `pr_history` holds.
- [ ] **S2.** When the forge read fails, the same builder is reported blocked with
  `PR state not checked: <reason>`; the reason is the read's own failure (unavailable,
  rate-limited until T, an answer with no usable state). With Tower down, `afx status` reads the
  forge itself; it reports "not checked" only when that read fails.
- [ ] **S3.** In the overview, a gate whose PR appears in the open-PR or recently-merged list the
  overview already fetched costs **zero** extra forge calls; otherwise one `pr-view` per distinct
  PR per Tower run (merged is final; closed holds until the PR is open again; a failed read waits
  a list period), and `codev doctor`'s hourly projection states that bound.
- [ ] **S4.** `porch pending` hides a pending gate tied to a merged or closed PR (counted in its
  "hidden" line with that reason; `--all` shows it), shows `PR state not checked: <reason>` when
  the read fails, and makes at most one `pr-view` per distinct PR among the gates that survived
  the existing file-only filter. `porch status <id>` states the gate's PR state the same way.
- [ ] **S5.** A non-`pr` gate requested *after* its PR merged (an old-style post-merge
  `verify-approval` still in flight) stays shown as waiting — including when its `requested_at`
  reads up to 5 minutes earlier than the forge's `mergedAt`.

The ordering and the records:

- [ ] **S6.** Every gate porch requests while a PR is on record carries that PR's number. A `pr`
  gate requested with no PR on record still goes out, with a warning and the
  `porch done <id> --pr N --branch B` that fixes it; porch hands no merge task until a PR is on
  record.
- [ ] **S7.** The merge task `porch next` hands (every PR-carrying protocol) names the PR number
  and the head SHA porch read when handing it, says to merge only on a `codev check pr N`
  `CLEAR` for that head, and gives the `pr-merge` command with both. Porch refuses to hand it
  while the local head, the pushed branch tip and the forge's head for PR N disagree, and names
  the two that differ.
- [ ] **S8.** The GitHub, GitLab and Gitea `pr-merge` presets merge only the named head when it
  is given (`--match-head-commit`, `--sha`, `head_commit_id` through `tea api`); without it they
  behave as today. Porch never hands a head that is not a full hexadecimal commit id.
- [ ] **S9.** A SPIR project and an ASPIR project each run end to end in a scratch repository
  twice — once with no verify ask, once with `porch verify --ask` — and after each merge the
  **base's** `status.yaml` reads `phase: verified`: without the ask, with
  `verify_skip_reason: "not requested"` and `verify-approval` never requested or approved; with
  the ask, with `verify_ask_reason` set and `verify-approval` approved — and with no commit after
  the merge in any run. The same for BUGFIX, AIR, PIR and MAINTAIN with their last gate.
- [ ] **S9a.** `porch verify <id> --ask "<reason>"` writes `context.verify_ask_reason`, commits
  and pushes it on the PR branch, and `porch status` shows `verify: asked — <reason>`; with no
  ask it shows `verify: not asked …`. It is refused with an empty reason, for a protocol with no
  `verify` phase, and once the project is `verified` (naming the recorded outcome).
- [ ] **S9b.** With no ask, `porch done` in `verify` requests no gate and writes `phase: verified`
  and `verify_skip_reason: "not requested"` in one commit; nothing marks `verify-approval`
  approved. With the ask, it requests `verify-approval` and the project waits at it.
- [ ] **S9c.** The `verify` task and the SPIR/ASPIR text tell the builder, asked or not, to show
  the PR's head running and write what was run and seen in its thread before `porch done`.
- [ ] **S10.** `porch done <id> --merged N` writes nothing, exits 0, and says the merged state
  is read from the forge.
- [ ] **S11.** Any porch command that writes for a project whose PR on record is merged (per a
  successful forge read) writes as today and prints that the record stays on the branch and
  reaches the base only through `porch repair`.
- [ ] **S12.** Porch refuses to commit a state change on a base branch (a default branch git
  records for any remote) or on a detached HEAD, names the branch and the checkout, and writes
  nothing; when git records no default branch, it refuses and prints an offline fix
  (`git symbolic-ref`) and an online one (`git remote set-head`).
- [ ] **S13.** Porch pushes to the branch's push remote by git's own precedence
  (`branch.<b>.pushRemote`, `remote.pushDefault`, `branch.<b>.remote`, then `origin`): a fork
  workspace configured that way needs no change to `origin`.

The stranded projects:

- [ ] **S14.** `porch repair` (no flag) on this repository changes nothing (clean `git status`,
  no ref moved) and lists every stranded project with its PR, the forge's merged time, the
  source of the repair and the proposed result; projects it cannot tie to a merged PR with
  certainty are listed as left alone, with the reason.
- [ ] **S15.** `porch repair --apply` refuses unless the tree is clean and the current branch
  has no commit beyond the fetched base; there it changes only the `status.yaml` of listed
  projects, in one commit, pushes the branch and prints the `pr-create` command. A restored file
  is byte-identical to its branch source; a synthesised one changes only `phase` and
  `context.repair`.
- [ ] **S16.** After that PR merges, `porch pending` on a fresh checkout of the base lists no
  gate for merged work — only asks that are really open (including any S5 legacy verify).

The text:

- [ ] **S17.** The ordering rule is the same paragraph in the `protocol.md` of BUGFIX, AIR, PIR,
  SPIR, ASPIR and MAINTAIN, in `codev/` and `codev-skeleton/` alike; phase prompts and both
  roles agree with it; none of them tells an agent to read a framework path to get it; no text
  in either tree tells a builder to merge before `porch next` hands the merge task, or to run
  `porch done --merged`. SPIR's and ASPIR's text in both trees states contract 6 (head shown
  running every time; the human's verify asked only on the architect's ask, recorded with
  `porch verify --ask`), and none of it says verify happens after the merge.
- [ ] **S18.** The follow-up for per-PR gates (a project holding several PRs, each with its own
  gate) is #2167, and the interim follow-on rule (contract 11) is in the builder and architect
  roles of both trees.
- [ ] **S19.** Existing tests pass; new behaviour has unit tests (gate→PR tie, display rules,
  merge task, base guard, push remote, repair dry-run/apply on fixtures) and the scratch-repo
  end-to-end runs of S9. Every criterion about git effects (S9, S11, S12, S13, S15) is tested
  against **real git** in temporary repositories — not under the test-mode short-circuit that
  makes `writeStateAndCommit` skip all git today, where "no commit after the merge" would pass
  without the feature.
- [ ] **S20.** With a builder whose gate is tied to merged #1 and whose open #2 is linked to the
  same issue, the Work view's attention list shows #2 as a PR row with #2's own age, and no row
  carries #1's gate.

## Constraints

The architect's brief (2026-12-10), held as requirements:

- **Nothing ever pushes to the base branch directly.** Every path to the base is a PR.
- **One source of truth per fact.** A fact the forge already holds (merged, closed, deployed) is
  not copied into `status.yaml`.
- **`status.yaml` is written only by porch** (the repair is a porch command).
- **Works on a protected base branch, and on forges other than GitHub**, through the forge
  concept commands (`pr-view`, `pr-merge`, `pr-list`, `recently-merged`, `pr-search`, and the
  `pr-create` command the repair prints for a human).
- **A builder's folder may be cleaned up right after the merge.** Nothing in the design needs a
  builder, a worktree or porch to run after the merge.
- **Small:** no new service; no new database table; no new forge concept (existing concepts gain
  at most an optional input).
- Issue #1229 carries no Baked Decisions section.

Standing constraints of this repository:

- Framework changes go in **both** `codev/` and `codev-skeleton/`; framework text reaches agents
  through the resolver (protocol text inlined at spawn, phase prompts via porch), never as "read
  `codev/protocols/…`".
- Gates stay human decisions (`--a-human-explicitly-approved-this`); porch stays a planner that
  emits tasks — it does not merge.
- The overview's forge budget (Spec 1647) bounds any new forge read in Tower.
- EXPERIMENT and RESEARCH open no PR in their protocol text; their text is out of scope (their
  readers get the same display rules where a PR is on record).

## Assumptions

- The `pr-view` presets (GitHub, GitLab, Gitea) report `state` and `mergedAt`; merged is
  `mergedAt` present or the state word `MERGED`/`merged`, normalised as `codev check pr` already
  does. The GitLab and Gitea presets are unverified against live forges here (their scripts say
  so); this spec adds the head-SHA input to them on the same terms.
- `gh pr merge --match-head-commit` exists in the gh versions in use (2.102.0 here); `glab mr
  merge --sha` and Gitea's REST merge option `head_commit_id` are documented equivalents. `tea
  pulls merge` has no head option, so the Gitea preset moves to the API passthrough its `pr-view`
  already uses.
- The git-effect criteria can be tested with real git: the repository already has real-git
  fixtures (`default-branch.test.ts`, `check/__tests__/helpers/git-fixture.ts`); the plan chooses
  how porch's git calls run for real in those tests (an injectable runner, or a harness outside
  the test-mode short-circuit).
- A PR's head carrying only porch commits on top of the code passes CI and `codev check pr` as
  it does today (#2073, Spec 1951).
- Most projects on the base were built by `afx spawn` on a `builder/<protocol>-<id>…` branch,
  which the repair uses to find a PR when the file names none.
- A legacy project's stranded records may still be on `origin/<builder-branch>` (Spec 1448 keeps
  it) — but not when the forge deleted the head branch on merge (#801), so the repair must work
  without them.

## Solution Approaches

### The options and what each costs

The records porch must place: the human's last gate decision (`pr`, `maintain-complete`, and
SPIR/ASPIR's `verify-approval`), the final record (`protocol complete`), and the PR facts
(opened, merged, closed). The hard case is a **human decision made after the merge** — SPIR and
ASPIR's `verify-approval` today.

| | (a) Nothing written after the merge **(recommended)** | (b) Porch opens a records-only PR | (c1) Post-merge records on the forge issue | (c2) Post-merge records in Tower's database |
|---|---|---|---|---|
| **How records reach the base** | In the PR, before its merge; merged/closed/deployed read from the forge | Pre-merge ones in the PR; post-merge ones in a second PR porch opens (from a branch it cuts from the base) | Pre-merge ones in the PR; post-merge ones as a structured comment (or the close) on the issue | Pre-merge ones in the PR; post-merge ones in a new global.db table |
| **SPIR/ASPIR `verify-approval` (the hard case)** | Decided **before** the merge, on the PR's head running — asked of the human only on the architect's request (owner ruling main-190); after the merge, deployment is read (`codev check deploy`), and a failure is a new issue | Stays after the merge; the approval and `protocol complete` go in the records PR | Stays after the merge; the approval is a comment porch posts (or the issue's close) | Stays after the merge; the approval is a row on one machine |
| **Who must act after the merge** | Nobody | Someone runs porch after the merge, and someone merges the records PR (a second review on a protected base; a maintainer for every fork contributor's project) | Someone runs porch after the merge (posts the comment) | Someone runs porch after the merge, on that machine |
| **Builder folder cleaned right after merge** | Fine | Porch must cut and push a branch with no worktree (git plumbing) | Fine (no git) | Fine |
| **One source of truth** | Yes: decisions in the file, PR facts on the forge | Yes, once the records PR merges; until then the file lies | Split: a decision lives on the forge, its siblings in the file; every reader must merge both | Split, and local: other clones, CI and adopters' other machines never see it |
| **Readers** | File + one forge read of the PR | File + forge read (until the records PR merges, the base is still behind) | File + forge read + issue comments per verify-phase project, with an authorship check (anyone can comment on a public issue) | File + Tower; without Tower, unknown |
| **Protected base / other forges / forks** | All fine: the only path is the PR | Needs `pr-create` + a merge by someone with rights each time; forks double maintainers' merges | Needs `issue-comment` (exists for all five providers); trusting comments is per-forge | Forge-neutral, but not durable or shared |
| **New machinery** | Head-bound merge input, forge-read overlay, verify phase reordered, repair command | All of (a)'s, plus branch-without-worktree, records-PR lifecycle, merge ownership | All of (a)'s, plus comment format, authorship rule, comment reads | All of (a)'s, plus a table, migrations, an API for readers |
| **Owner workflow change** | The builder shows the PR head running before the merge (in this repo: install or `afx dev` the head, not `main`); the human is asked to verify only when the architect asks | None for verify; a records PR per SPIR/ASPIR project to merge | None for verify | None |
| **Risk** | Low — removes the post-merge writer instead of routing it | Medium — the records PR is itself a merge that can be skipped, which is today's failure moved one step | Medium — spoofable record; two stores to reconcile | High — records not durable or reachable by anyone else |

The overlay that stops false "blocked" rows (S1–S5), the head-bound merge (S7–S8), the base guard
and push remote (S12–S13) and the repair (S14–S16) are the same in every column; the options
differ only in where post-merge decisions live.

### Approach 1 (a): Nothing written after the merge — recommended

Every record the merge needs is committed and pushed before it, porch hands the merge task only
then, and the merge is bound to that head. Post-merge facts are read, not stored:
`porch done --merged` stops writing; readers ask the forge whether the gate's PR is open, merged
or closed; `codev check deploy` answers "deployed". SPIR and ASPIR move `verify` ahead of the
merge: `pr` approved → `verify` (the builder shows the PR's head running: `afx dev`, or install
the head) → `verify-approval` only if the architect asked for it, else a skip recorded as
`not requested` → `protocol complete` → the same head-bound merge task every protocol gets
(contract 6; the owner's ruling main-190).

- **Pros:** removes the writer that strands records rather than adding a second path for it;
  meets every constraint in the brief without new machinery for post-merge state; one terminal
  shape for all six protocols; the builder is done at the merge, so cleanup right after is
  natural; for fork contributors the maintainer's merge carries the full record when porch
  finished first, and readers derive the rest from the forge when it did not.
- **Cons:** SPIR/ASPIR's verify is no longer "after the merge": in this repository the owner
  today installs `main` after the merge and approves verify there (spir-1951, -1963, -1647
  threads); under (a) the check runs on the PR's head before the merge, and the owner ruled
  (main-190) that his own verify answer is asked only when the architect asks for it. A problem
  found only after the merge (in the deployed environment) is a new issue, not a reopened gate.
- **Risk / complexity:** low to medium; most of the work is the read overlay and the protocol
  text, both needed under any option.

**Why recommended.** The issue's root cause is using an ephemeral PR branch as storage for facts
that arrive after it is merged. (b) and (c) keep that writer and give it a second road, and each
road can itself be skipped or doubted; (a) removes the writer. It is the only option under which
the brief's "a builder's folder may be cleaned up right after the merge" holds for SPIR/ASPIR
without porch cutting branches on its own, and the only one that needs nothing from anyone after
the merge.

### Approach 2 (b): Porch opens its own records-only PR

Porch keeps writing post-merge records; when it writes for a project whose PR merged, it puts the
record on a records branch (cut from the base with git plumbing when no worktree exists) and opens
or updates one records PR per project via `pr-create`. This is what builders do by hand today,
about twenty times so far.

- **Pros:** keeps SPIR/ASPIR's post-merge verify exactly as the owner uses it; automates an
  existing practice.
- **Cons:** every SPIR/ASPIR project costs two PRs and two merges; on a protected base the records
  PR needs a reviewer; a fork contributor cannot merge it, so maintainers merge each one; until it
  merges the base is still wrong (readers still need the overlay); porch must create branches
  without a worktree and track the records PR's lifecycle; someone must run porch after the merge.
- **Risk:** medium — the records PR is itself a merge that can be left undone, which is today's
  failure one step later.

**Pick this instead if** the owner wants verify to remain a human gate *after* the merge. Then
(a)'s ordering, overlay, guard and repair still apply, and (b) carries only SPIR/ASPIR's verify
records.

### Approach 3 (c1): Post-merge records on the forge issue

`porch approve <id> verify-approval` after the merge posts a structured comment on the project's
issue (`issue-comment`, available for GitHub, GitLab, Gitea, Jira and Linear), or closes it; readers
take "verified" from there.

- **Pros:** no second PR; no git after the merge; works for forks.
- **Cons:** a comment is writable by anyone who can comment, so readers need a per-forge
  authorship check; closing as the signal collides with `Closes #N` auto-close and with trackers'
  own workflows; projects without an issue have nowhere to write; two stores to reconcile for one
  project's state; one comment read per verify-phase project.
- **Risk:** medium.

### Approach 4 (c2): Post-merge records in Tower's database

A table in `~/.agent-farm/global.db` holds post-merge decisions.

- **Pros:** fast local reads; no forge writes.
- **Cons:** local to one machine — invisible to other clones, CI, other machines and anyone
  reading the repository; lost with the machine; a new table, which the brief allows only with a
  reason this option cannot give; Tower must run for porch to read its own state.
- **Risk:** high. Not recommended.

### What the recommendation specifies (contracts)

These hold under (a), with SPIR/ASPIR's verify asked of the human only on request — the owner's
ruling main-190 ("default-skip", 2026-12-10 01:56:24 UTC).

1. **The gate's PR.** The gate record (`GateStatus` in porch's types) gains `pr: <number>`: the PR
   the gate decides, written by porch when it requests any gate while the project has a PR on
   record (the last `pr_history` entry). Requesting a `pr` gate with no PR on record is not
   refused — the human's ask goes out — but porch warns and prints the `porch done --pr` command;
   the PR must be on record before porch hands a merge task (contract 4). A legacy record without
   `pr` is tied, for the `pr` gate only, to the last `pr_history` entry; with neither, it is shown
   as today with `(no PR on record; porch repair checks it)`.
2. **Display rule (every reader).** A gate that is `pending` with `requested_at` is **waiting**
   unless a successful forge read of its PR says it is closed, or says it is merged and the gate
   ended with the merge: a `pr` gate always does (it decides the merge); any other gate does only
   when it was requested at least 5 minutes before the forge's `mergedAt`. The margin absorbs a
   slow local clock in the direction that matters: a gate requested after the merge — a legacy
   post-merge `verify-approval` — must never be hidden by a clock that runs behind. Waiting with a
   failed read is shown with `PR state not checked: <reason>`. Not waiting is shown as
   `PR #N merged` / `PR #N closed` (panel, `afx status`, `porch status`) or hidden and counted
   (`porch pending`, with `--all` showing it).
3. **How each reader reads, cheaply.** The overview reads only *live* builders' files, so the
   gates it judges are bounded by the live builders. It decides from the open-PR list and the
   24-hour recently-merged list it already fetches; only a gate's PR in neither costs one
   `pr-view`. Those reads are deduplicated by PR number with one read in flight per PR; a
   `merged` answer is final and kept for the life of the Tower process; a `closed` answer is kept
   until the PR shows up in the open list again; a failed read is not retried before the next
   list period. So each such PR costs one call per Tower run, and `codev doctor`'s hourly
   projection (Spec 1647) states that bound. The overview's builder record carries the result in
   its existing `pr` field (Spec 2045), which gains `state`: `open`, `merged`, `closed`, or
   `not checked` with the reason. Its `merged` and the machine read's `MachineBuilderPr.merged`
   (Spec 2041) both become "the forge says merged" (`state === 'merged'`), read rather than taken
   from `pr_history`, so neither field rots once `--merged` stops writing; their doc comments say
   so. `blocked`, `blockedGate`, `blockedSince` and `prReady` derive from the same read, so VS Code,
   the dashboard and the panel need no rule of their own. `afx status` uses the overview's answer
   when Tower is up and makes its own `pr-view` per such gate when it is not (Tower being down is
   not a failed read; a read that fails or exceeds a few seconds is). `porch pending` and `porch status`
   make one `pr-view` per distinct PR among the gates left after the file-only filter, a few at a
   time, and cache nothing between runs. A forge answer without a usable state or timestamp is a
   failed read.
4. **The merge task.** Handed by `porch next` once the final record is written and pushed: it
   names PR N and head S, says to merge only on `codev check pr N` reporting `CLEAR` for head S,
   and gives the `pr-merge` command with `CODEV_PR_NUMBER=N` and the new optional
   `CODEV_PR_HEAD_SHA=S`. With no PR on record porch hands no merge task; it prints the
   `porch done --pr` command instead. S is the local head, checked to be a full hexadecimal
   commit id (40 or 64 characters) before it is handed to any script, and three identities must
   agree before porch hands the task: the local head, the push remote's branch tip, and PR N's head as the forge reports it
   (`pr-view`'s `headRefOid`). Any disagreement → no merge task; porch names which two differ (push,
   or the PR points at another branch). When `pr-view` cannot be read or supplies no head, porch
   hands the task with `forge head not checked`; the forge-side binding still refuses any other
   head. With `pr-merge` disabled (a fork contributor, a maintainer-only
   merge) the task says the PR is complete for review and that the project ends when the
   maintainers merge it; the architect is told the same.
5. **`pr-merge` presets.** With `CODEV_PR_HEAD_SHA` set: GitHub `--match-head-commit`, GitLab
   `--sha`, and Gitea through the API passthrough (`tea api`, as its `pr-view` already does) with
   `head_commit_id`, since `tea pulls merge` has no such flag. Unset: unchanged. A hand-written override receives the
   variable and binds the head only if it uses it.
6. **SPIR/ASPIR `verify` before the merge; the human asked only on request** (ruling main-190).
   SPIR and ASPIR alike. After the `pr` gate is approved, `porch next` moves the project to
   `verify` and hands its task. The `pr` gate's approval no longer means "merge now" for
   SPIR/ASPIR.
   - **The builder's work, every time, asked or not.** Show the PR's head running — `afx dev` on
     the worktree, or an install of the head, whatever runs this change — and write what was run
     and what was seen in the builder's thread, committed on the PR branch, before `porch done`.
     Porch cannot check that this happened; the protocol text requires it, and the thread entry
     rides the PR to the base. Only the human's second answer is dropped by default, not this.
   - **How the architect asks (the one mechanism).** The architect sends the builder the ask with
     a reason; the builder records it with `porch verify <id> --ask "<reason>"`. Porch writes
     `context.verify_ask_reason: "<reason>"` to `status.yaml`, commits and pushes it on the PR
     branch (commit `chore(porch): <id> verify asked: <reason>`), so the ask rides the PR to the
     base. It is accepted from any phase until verify's outcome is written; for a protocol
     without a `verify` phase, or once the project is `verified`, it is refused and names the
     recorded outcome (re-opening it is the existing `porch rollback <id> verify`, on the
     architect's word). An empty reason is refused. No human flag is needed: an ask adds a human
     decision, it never removes one.
   - **Visible in `porch status`.** For SPIR/ASPIR, `porch status` shows one verify line:
     `verify: asked — <reason>`, or `verify: not asked (recorded as skipped when verify
     completes)`, or after completion the outcome (`approved at T` / `skipped: <reason>`). The
     `verify` task `porch next` hands says the same.
   - **When asked.** `porch done` in `verify` requests `verify-approval` (with `pr: N`, contract
     1); the architect relays the human's answer; the builder runs `porch approve <id>
     verify-approval --a-human-explicitly-approved-this`, which writes `protocol complete`; or,
     on the human's word, `porch verify <id> --skip "<reason>"`.
   - **When not asked.** `porch done` in `verify` requests no gate. It writes `phase: verified`
     and `context.verify_skip_reason: "not requested"` in one commit (`chore(porch): <id> verify
     not requested; protocol complete`) and pushes it. The `verify-approval` gate is left as it
     was — never marked approved, never given a `requested_at` — so no reader shows it and no
     approval is invented.
   - Either way, `porch next` then hands the merge task of item 4.
7. **After the merge.** `porch done --merged` writes nothing (S10). A porch write for a project
   whose PR on record reads merged still writes to the builder's branch and says it will not
   reach the base except through `porch repair` (S11). That read is attempted only once the
   project's `pr` gate has been requested, is bounded to a few seconds, and never blocks, delays
   past its bound, or fails the write: no answer means no notice. `porch next` on a project at its final
   record whose PR reads merged returns `complete` with no merge task.
8. **Base guard and push remote.** The base branch names are the default branches git records
   for the repository's remotes (`refs/remotes/*/HEAD` — in a fork workspace, `origin/HEAD` is
   the upstream's). Porch refuses to commit a state change when the current branch has one of
   those names, or when HEAD is detached; when no remote records a default branch it refuses and
   prints two fixes: the offline one, `git symbolic-ref refs/remotes/origin/HEAD
   refs/remotes/origin/<branch>`, and the online one, `git remote set-head origin --auto`. This
   deliberately differs from `resolveDefaultBranch` (which guesses `main` when `origin/HEAD` is
   unset): that helper picks a branch to compare against, where a wrong guess costs a wrong diff;
   this guard decides whether a write may land on the base, where a wrong guess could push to it.
   Porch pushes to the branch's push remote by git's precedence (S13), with `-u` only when the
   branch has no upstream yet (`<b>@{upstream}` does not resolve); a push remote of `.` (a local
   upstream) is refused, as there is no remote to carry the record.
   *Amended 2026-12-10:* this spec first said "pushes with `-u`" unconditionally. The architect
   accepted the departure at plan review. With a fork set as `pushRemote` or `remote.pushDefault`,
   `-u` would rewrite the branch's upstream to the fork, changing the user's configuration, where
   plain `git push` leaves it alone. `-u` is kept for the case it exists for: a new branch getting
   upstream tracking.
9. **`porch repair [--apply]`.** Dry-run by default; reads and fetches only.
   - **Scope:** every project in the checkout's `codev/projects/` whose phase is not terminal and
     whose PR is merged per the forge. The PR comes from the file; else from the forge's merged
     PRs whose head branch is `builder/<protocol>-<id>` or starts with `builder/<protocol>-<id>-`
     (`recently-merged` with no since-date, or `pr-search` where the provider can query by head
     branch), accepted only when exactly one matches. A provider that can do neither leaves those
     projects listed as `no PR found`.
   - **Left alone, and listed with the reason:** open or closed-unmerged PRs; no PR found; several
     candidates; a failed read; a project whose builder worktree still exists (`git worktree
     list`: its builder may still be working).
   - **Source of the repaired file, in order:** (1) the newest `status.yaml` for the project on
     any remote's copy of the project's branch (`refs/remotes/*/<branch>`, after a fetch) whose
     commit descends from the merged head, restored **byte for byte** as #1228 did — after
     checking that it parses, names the same id and protocol, and is not at an earlier phase than
     the base's copy; a file that fails a check leaves the project alone. A restored record that
     still holds an open ask (a legacy post-merge `verify-approval` requested and not decided) is
     restored as it is, and then shows as waiting by contract 2. (2) Only when no such record
     exists: a porch-written terminal record — `phase: verified`; gates, approvals and
     `verify_skip_reason` untouched (no decision is invented or skipped on anyone's behalf); and
     `context.repair` set to one line naming the PR, its merged time, and that no later record was
     found.
   - **`--apply`:** refuses unless the working tree is clean and the current branch has no commit
     beyond the freshly fetched base (a dedicated branch the human cut for the repair) — so it is
     never the base, and never a feature branch. It writes only the listed files, commits them
     once, pushes the branch to its push remote, and prints the `pr-create` command for the human
     to run. If the push fails, the commit stays local and porch prints the `git push` that
     retries it. A human reviews and merges the PR.
10. **The ordering paragraph** ("Merge last"), identical in the six protocols' `protocol.md` in
   both trees: record the approval with `porch approve`; run `porch next`, which writes the final
   record and pushes it; wait for `codev check pr` `CLEAR` on that head; merge exactly the head
   porch names; your thread's last entry goes in before the merge too; after the merge, porch
   records nothing that reaches the base. The phase prompts (`pr.md` for BUGFIX/AIR, `review.md`
   for PIR/SPIR/ASPIR/MAINTAIN, SPIR/ASPIR's verify text, the builder prompts) and both roles
   agree with it: the architect relays the human's approval and the builder merges the head porch
   names; no role sends "please merge"; no text names `porch done --merged`; SPIR/ASPIR builders
   report "complete, merged, ready for cleanup" like everyone else. SPIR/ASPIR's verify text, the
   SPIR/ASPIR builder prompts and both roles say contract 6 in their own place: the builder
   always shows the head running and writes it in its thread before `porch done`; the human's
   `verify-approval` is asked only when the architect asks; the architect asks by sending the
   builder the ask and a reason, and the builder records it with `porch verify <id> --ask`.
11. **Follow-on PR (interim rule; full form is #2167).** A gate decides the PR it
   was requested for. A PR opened later in the same project has no porch gate: it is never shown
   under an earlier gate or with that gate's age. Its wait shows as the open PR it is: the Work
   view's attention list today drops an open PR linked to a builder unless that builder is
   `prReady` (`NeedsAttentionList`), which would make a follow-on PR vanish once the overlay
   clears the old gate; so an open PR linked to a builder with no gate waiting on *that* PR is
   listed on the same terms as an unaffiliated PR (when the forge says a review is outstanding),
   with the PR's own age. The builder records it with `porch done --pr`, and the architect brings
   it to the human as a merge word like any PR.
   *Reading, recorded 2026-12-10 (accepted by the architect at plan review):* "no gate waiting on
   *that* PR" means the PR is not the one the builder's `pr` gate decides: the gate's recorded
   `pr`, or, before that gate is requested, the last `pr_history` entry, which is the PR it will
   be asked for. Read literally, the rule would list every builder PR still under review before
   porch asks anyone, undoing #927's rule that a PR row appears only when porch asks a human.
12. **Edges.**
   - *Mixed versions.* `GateStatus.pr` is additive: an older porch writes gates without it (new
     readers fall back to the last `pr_history` entry for the `pr` gate, else `no PR on record`);
     older readers ignore it and keep showing false rows until they are upgraded — the fix lives
     in the reader. An older porch's `--merged` records stay valid; new readers prefer the forge.
   - *Closed.* A closed, unmerged PR ends its gate whenever the gate was requested; if the PR is
     reopened, it is open again and the gate waits again.
   - *Restart.* Tower's PR-state cache is memory only; after a restart the next overview build
     reads again, within the S3 bound.
   - *Forge unreachable while handing the merge task.* Porch hands it with
     `forge head not checked` (contract 4); the forge-side binding still holds.
   - *Two porch commands at once in one worktree.* Unchanged from today (each commits its own
     write; a lost push race fails loudly).

## Open Questions

**Critical (the owner decides at `spec-approval`)**

1. ~~(a) or (b) for SPIR/ASPIR's verify, and how many asks?~~ **Resolved by the owner:**
   "RULED main-190: default-skip" (Decisions tab, 2026-12-10 01:56:24 UTC, relayed by the
   architect). That is option (a) with (a-iii): nothing is written after the merge; SPIR/ASPIR's
   verify is the builder showing the PR's head running before the merge; the human's
   `verify-approval` is asked only when the architect asks for it, and is otherwise recorded as
   skipped, `not requested` (contract 6). The alternatives weighed were (a-i) two gates by
   default, (a-ii) one combined gate, and (b) a porch-opened records PR with verify after the
   merge.

**Important (shape the design; recommendation given)**

2. ~~Should `porch repair --apply` open the PR itself?~~ Resolved: no. It pushes a dedicated
   branch and prints the `pr-create` command; opening the PR stays a human act, porch stays a
   planner, and there is no half-made PR to recover from.
3. **Per-PR gates now or later?** Recommended later, as #2167 (filed): giving a finished project
   a new gate reopens porch's state machine (phase, rollback, completion), which is its own
   design. The interim rule (contract 11) stops the false row now.

**Nice-to-know**

4. Whether `codev doctor` should warn when a `pr-merge` override ignores `CODEV_PR_HEAD_SHA`.
   Not needed for any criterion.

## Test Scenarios

**Display (unit, fixtures + a fake forge runner)**

1. Pending `pr` gate tied to #N; forge says merged after the gate's `requested_at` → not
   waiting, `PR #N merged`. Closed → `PR #N closed`. Open → waiting.
2. Same with the read failing (unavailable; rate-limited until T; Tower down for `afx status`) →
   waiting with `PR state not checked: <reason>`.
3. Adopter shape 2: a worktree holding the base's stale file (gate tied to merged #1) on a new
   branch with open #2 → builder not blocked; #2 appears among open PRs; no gate shows #1's age.
4. Legacy post-merge verify: `verify-approval` requested after #N merged → still waiting; the
   same with `requested_at` 4 minutes *before* `mergedAt` (slow clock) → still waiting; 10
   minutes before → not waiting. A `pr` gate with #N merged → not waiting at any timing.
4a. Follow-on PR (S20): builder's gate tied to merged #1, open #2 linked to the same issue →
   attention list has a PR row for #2 with #2's age, no gate row.
4b. Overview fields: `pr.merged` and `MachineBuilderPr.merged` true for a forge-merged PR whose
   `pr_history` has no `merged` flag; `pr.state` is `not checked` with the reason when the read
   fails.
5. Overview call count: #N in the fetched open list → 0 extra calls; in neither list → one
   `pr-view`, then 0 within the list period.
6. `porch pending`: 3 gates (open, merged, unreadable) → one listed, one hidden and counted, one
   listed with the not-checked note; `--all` lists all three.
7. Legacy gate with no PR anywhere → listed with `(no PR on record; porch repair checks it)`.

**Ordering and records (unit + scratch-repo end to end)**

8. `pr` gate request with empty `pr_history` → gate requested, warning with the `--pr` command;
   the later `porch next` hands no merge task until a PR is recorded. With a PR on record → the
   gate carries `pr: N`.
9. Merge task after the last approval names N and the pushed head S; an unpushed local commit →
   no merge task, "push first"; the forge's head for N differs from S → no merge task, both
   named; `pr-view` unreadable → task handed with `forge head not checked`.
9a. A write-path forge read that hangs past its bound → the write completes, no notice.
10. Each `pr-merge` preset with and without `CODEV_PR_HEAD_SHA` produces the expected command
   (GitHub can be checked against `gh`'s argument parsing; GitLab/Gitea by script text).
11. End to end in a scratch repository with a local bare remote and forge concepts overridden by
   local scripts (merge = `git merge --no-ff` of the named head into the bare base, refusing any
   other head): BUGFIX, AIR, PIR, MAINTAIN each run to the merge with their last gate approved;
   SPIR and ASPIR each run twice — no verify ask (base reads `verified`,
   `verify_skip_reason: "not requested"`, `verify-approval` untouched) and with
   `porch verify --ask` (base reads `verified`, the ask reason, `verify-approval` approved). No
   commit follows the merge in any run. A push after porch's head → the fake forge refuses the
   merge.
11a. `porch verify --ask`: in `implement` and in `verify` → recorded, pushed, shown by
   `porch status`; empty reason → refused; on a BUGFIX project → refused; on a `verified`
   project → refused naming `not requested`; after `porch rollback <id> verify` → accepted.
12. `porch done --merged N` → exit 0, nothing written, the notice.
13. A porch write after the PR reads merged → written to the branch, with the notice.
14. Base guard (real git): a checkout on the default branch with the only copy of a project →
   `porch approve` refuses, no commit; a fork layout (`origin/HEAD` upstream, push remote `fork`)
   on `main` → refused; detached HEAD → refused; no remote HEAD recorded → refusal printing the
   offline `git symbolic-ref` fix and the online `set-head` fix; after the offline fix → writes.
15. Push remote (real git): `branch.<b>.pushRemote=fork` → porch pushes to `fork`; nothing
   configured → `origin`; a push remote of `.` → refused.

**Repair (fixtures + this repository, read-only)**

16. Dry-run on fixtures covering: a remote branch (on `origin` and on a second remote) holding a
   newer record (byte for byte), a branch record that fails validation, a restored record with an
   open post-merge verify ask (restored, then shown waiting), no branch (synthesised record, gates
   untouched), open PR, closed-unmerged, no PR found, two candidate PRs, a live worktree, a forge
   read failure — each listed with the right outcome; nothing changes.
17. Dry-run on this repository → lists the stranded projects; `git status` clean, no ref moved.
18. `--apply` on the base branch, on a dirty tree, and on a branch with its own commits → each
   refused; on a fresh branch cut from the base → only listed `status.yaml` files change, one
   commit, the branch pushed, the `pr-create` command printed; a failed push leaves the commit
   and prints the retry.

**Text**

19. A check that the "Merge last" paragraph is byte-identical across the six protocols in both
   trees, and that no framework file names `porch done --merged` or tells a builder to merge
   before porch's merge task.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A change needed the human's verify and nobody asked (default-skip, ruling main-190) | Medium | Medium | The builder's head-running check is required every time and written in its thread, so the evidence is in the PR; the ask can be recorded at any phase until verify completes, and `porch rollback <id> verify` reopens it before the merge; after the merge it is a new issue |
| A human merges in the forge's web UI before porch's final record | Medium | Low | Readers derive from the forge (no false row); porch warns on later writes; `porch repair` carries records when wanted |
| Forge unreachable makes true asks look uncertain | Medium | Low | Never hidden on missing evidence; the reason is shown |
| Extra forge calls strain the overview budget | Low | Medium | Reuse of lists already fetched; at most one cached `pr-view` per uncovered gate; counted in the Spec 1647 budget |
| Base guard blocks a workflow that ran porch on `main` | Low | Medium | Clear refusal naming the branch; such writes already land on `main` unreviewed, which the brief forbids |
| Checkouts without `origin/HEAD` (`git init` + `remote add`, CI checkouts) refuse every porch write | Low | Medium | The refusal prints an offline fix (`git symbolic-ref`) and the online one; `git clone` sets it by default |
| Builders skip `--pr` and the gate has no PR to tie | Medium | Low | The gate still goes out, with a warning and the exact command; no merge task until it is recorded; the prompts put it in the PR step |
| A follow-on PR's wait vanishes once the old gate is cleared | Medium (found in review) | Medium | S20: an open PR linked to a builder with no gate waiting on it lists as a PR row |
| A slow local clock hides a real post-merge ask | Low | Medium | 5-minute margin, applied only to non-`pr` gates and only toward showing |
| Repair ties a project to the wrong PR | Low | Medium | Only an exact single match counts; anything else is left alone and listed; output reviewed in a PR |
| GitLab/Gitea head-binding unverified live | Medium | Low | Same "unverified" note as their existing scripts; without the variable they behave as today |
| A hand-written `pr-merge` override ignores the head SHA | Low | Low | Documented; the forge's own protections still apply |

## References

- Issue #1229 and its comments (fork flow, 2026-07-23; adopter evidence, 2026-11-11 and
  2026-12-10); the architect's brief and addition, 2026-12-10.
- Spec 653 (multi-PR lifecycle, verify phase), Spec 1448 (`afx cleanup` keeps the remote
  branch), Spec 1647 (overview forge budget), Spec 1951 (`codev check pr`, porch-only heads),
  Spec 2045 (overview builder `pr` field).
- #1732 (adopter report of the same failure: post-merge bookkeeping strands on the merged
  branch; also its trap: cherry-picked records never empty `origin/main..branch`, so the repair
  compares content, not SHAs) — resolved by this spec.
- #1733 (every porch write moves the PR head; stale-green risk at the gate) — its merge-time half
  is contract 4 (merge only the named head, on `CLEAR` for that head); its CI-cost half is #2073.
- #2167 (follow-up: a project can hold more than one PR, each with its own gate).
- #801 (post-merge push fails when the branch was deleted), #802 (orphan bookkeeping commits) —
  both become rare (only merges that overtake porch); not closed by this spec.
- #966 (merged-but-pending `prReady`), #1759 (`porch pending` stale filter), #2073 (CI skips
  `status.yaml`-only pushes).
- Hand-made records PRs: #1228, #2046, #2019, #1983, #1981, #1979, #1822, #1587, #1579, #1572.
