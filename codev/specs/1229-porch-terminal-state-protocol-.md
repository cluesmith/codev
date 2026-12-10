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
   rate-limited, Tower not running for a Tower-only read) → the ask is shown with **PR state not
   checked: <reason>**. Nothing is hidden on missing evidence, and nothing is guessed.
2. **The ordering is the default and porch enforces the parts it can:** the human's approval is
   recorded with `porch approve` → `porch next` writes the final record and pushes it → the
   checks run on that head → the merge takes **exactly that head**. Porch's merge task names the
   PR and the head SHA, and the forge presets refuse to merge any other head.
3. **SPIR and ASPIR verify before the merge** (recommended; see Solution Approaches). The
   `verify` phase checks the PR's head running, its `verify-approval` is decided while the PR is
   open, and the merge comes last — the same terminal shape as every other protocol. After the
   merge, whether the change reached its environment is read from the forge by
   `codev check deploy`, never recorded.
4. **A merge that overtakes porch is survivable, not silent.** Records porch writes after its
   project's PR merged still land on the builder's branch (the builder's own loop needs them), and
   every such command says the record will not reach the base. Readers never depend on them.
5. **Porch never commits on the base branch**, and it pushes a builder's branch to the remote git
   would push that branch to (so forks work without hand surgery).
6. **What is already stranded is repaired once, by a human, through a PR**: `porch repair` lists
   every stranded project (dry-run by default) and, with `--apply`, puts the repaired files on a
   branch and opens one records PR. It never writes to the base and never rewrites silently.
7. **The protocol text carries the ordering**, identically in both trees, in the text porch and
   `afx spawn` already deliver (each protocol's `protocol.md`, inlined at spawn, and its phase
   prompts), and the roles stop telling anyone to "merge" before porch has spoken.
8. **A follow-on PR in a finished project** has a stated rule now and its own gate later (a
   follow-up issue).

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
  pulled by a second branch).
- [ ] **S2.** When the forge read fails, the same builder is reported blocked with
  `PR state not checked: <reason>`; the reason is the read's own failure (unavailable,
  rate-limited until T, Tower not running).
- [ ] **S3.** In the overview, a gate whose PR appears in the open-PR or recently-merged list the
  overview already fetched costs **zero** extra forge calls; otherwise at most one `pr-view` per
  gate per list-cache period (3 minutes), counted in the overview's forge budget.
- [ ] **S4.** `porch pending` hides a pending gate tied to a merged or closed PR (counted in its
  "hidden" line with that reason; `--all` shows it), shows `PR state not checked: <reason>` when
  the read fails, and makes at most one `pr-view` per gate that survived the existing file-only
  filter. `porch status <id>` states the gate's PR state the same way.
- [ ] **S5.** A gate requested *after* its PR merged (an old-style post-merge `verify-approval`
  still in flight) stays shown as waiting.

The ordering and the records:

- [ ] **S6.** Porch refuses to request a `pr` gate while the project has no PR on record, and
  prints the `porch done <id> --pr N --branch B` that fixes it. Every gate porch requests while a
  PR is on record carries that PR's number.
- [ ] **S7.** The merge task `porch next` hands (every PR-carrying protocol) names the PR number
  and the head SHA porch read when handing it, says to merge only on a `codev check pr N`
  `CLEAR` for that head, and gives the `pr-merge` command with both. Porch refuses to hand it
  while the local head is not the pushed branch tip.
- [ ] **S8.** The GitHub, GitLab and Gitea `pr-merge` presets merge only the named head when it
  is given (`--match-head-commit`, `--sha`, `head_commit_id`); without it they behave as today.
- [ ] **S9.** A SPIR project and an ASPIR project run end to end in a scratch repository: after
  the merge, the **base's** `status.yaml` reads `phase: verified` with `verify-approval`
  approved (or `verify_skip_reason` set) — with no commit after the merge. The same for BUGFIX,
  AIR, PIR and MAINTAIN with their last gate.
- [ ] **S10.** `porch done <id> --merged N` writes nothing, exits 0, and says the merged state
  is read from the forge.
- [ ] **S11.** Any porch command that writes for a project whose PR on record is merged (per a
  successful forge read) writes as today and prints that the record stays on the branch and
  reaches the base only through `porch repair`.
- [ ] **S12.** Porch refuses to commit a state change on the base branch (the remote's default
  branch as git records it), names the branch and the checkout, and writes nothing; when git
  records no default branch, it refuses and prints the command that records one.
- [ ] **S13.** Porch pushes to the branch's push remote by git's own precedence
  (`branch.<b>.pushRemote`, `remote.pushDefault`, `branch.<b>.remote`, then `origin`): a fork
  workspace configured that way needs no change to `origin`.

The stranded projects:

- [ ] **S14.** `porch repair` (no flag) on this repository changes nothing (clean `git status`,
  no ref moved) and lists every stranded project with its PR, the forge's merged time, the
  source of the repair and the proposed result; projects it cannot tie to a merged PR with
  certainty are listed as left alone, with the reason.
- [ ] **S15.** `porch repair --apply` refuses on the base branch; on another branch it changes
  only the `status.yaml` of listed projects, in one commit, pushes the branch and opens one PR.
- [ ] **S16.** After that PR merges, `porch pending` on a fresh checkout of the base lists no
  gate for merged work — only asks that are really open (including any S5 legacy verify).

The text:

- [ ] **S17.** The ordering rule is the same paragraph in the `protocol.md` of BUGFIX, AIR, PIR,
  SPIR, ASPIR and MAINTAIN, in `codev/` and `codev-skeleton/` alike; phase prompts and both
  roles agree with it; none of them tells an agent to read a framework path to get it; no text
  in either tree tells a builder to merge before `porch next` hands the merge task, or to run
  `porch done --merged`.
- [ ] **S18.** The follow-up for per-PR gates (a project holding several PRs, each with its own
  gate) is #2167, and the interim follow-on rule (contract 11) is in the builder and architect
  roles of both trees.
- [ ] **S19.** Existing tests pass; new behaviour has unit tests (gate→PR tie, display rules,
  merge task, base guard, push remote, repair dry-run/apply on fixtures) and the scratch-repo
  end-to-end runs of S9.

## Constraints

The architect's brief (2026-12-10), held as requirements:

- **Nothing ever pushes to the base branch directly.** Every path to the base is a PR.
- **One source of truth per fact.** A fact the forge already holds (merged, closed, deployed) is
  not copied into `status.yaml`.
- **`status.yaml` is written only by porch** (the repair is a porch command).
- **Works on a protected base branch, and on forges other than GitHub**, through the forge
  concept commands (`pr-view`, `pr-merge`, `pr-create`, `pr-list`, `recently-merged`).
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
  merge --sha` and Gitea's `head_commit_id` merge option are documented equivalents.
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
| **SPIR/ASPIR `verify-approval` (the hard case)** | Decided **before** the merge, on the PR's head running; after the merge, deployment is read (`codev check deploy`), and a failure is a new issue | Stays after the merge; the approval and `protocol complete` go in the records PR | Stays after the merge; the approval is a comment porch posts (or the issue's close) | Stays after the merge; the approval is a row on one machine |
| **Who must act after the merge** | Nobody | Someone runs porch after the merge, and someone merges the records PR (a second review on a protected base; a maintainer for every fork contributor's project) | Someone runs porch after the merge (posts the comment) | Someone runs porch after the merge, on that machine |
| **Builder folder cleaned right after merge** | Fine | Porch must cut and push a branch with no worktree (git plumbing) | Fine (no git) | Fine |
| **One source of truth** | Yes: decisions in the file, PR facts on the forge | Yes, once the records PR merges; until then the file lies | Split: a decision lives on the forge, its siblings in the file; every reader must merge both | Split, and local: other clones, CI and adopters' other machines never see it |
| **Readers** | File + one forge read of the PR | File + forge read (until the records PR merges, the base is still behind) | File + forge read + issue comments per verify-phase project, with an authorship check (anyone can comment on a public issue) | File + Tower; without Tower, unknown |
| **Protected base / other forges / forks** | All fine: the only path is the PR | Needs `pr-create` + a merge by someone with rights each time; forks double maintainers' merges | Needs `issue-comment` (exists for all five providers); trusting comments is per-forge | Forge-neutral, but not durable or shared |
| **New machinery** | Head-bound merge input, forge-read overlay, verify phase reordered, repair command | All of (a)'s, plus branch-without-worktree, records-PR lifecycle, merge ownership | All of (a)'s, plus comment format, authorship rule, comment reads | All of (a)'s, plus a table, migrations, an API for readers |
| **Owner workflow change** | Verify happens on the PR head before the merge (in this repo: install or `afx dev` the head, not `main`) | None for verify; a records PR per SPIR/ASPIR project to merge | None for verify | None |
| **Risk** | Low — removes the post-merge writer instead of routing it | Medium — the records PR is itself a merge that can be skipped, which is today's failure moved one step | Medium — spoofable record; two stores to reconcile | High — records not durable or reachable by anyone else |

The overlay that stops false "blocked" rows (S1–S5), the head-bound merge (S7–S8), the base guard
and push remote (S12–S13) and the repair (S14–S16) are the same in every column; the options
differ only in where post-merge decisions live.

### Approach 1 (a): Nothing written after the merge — recommended

Every record the merge needs is committed and pushed before it, porch hands the merge task only
then, and the merge is bound to that head. Post-merge facts are read, not stored:
`porch done --merged` stops writing; readers ask the forge whether the gate's PR is open, merged
or closed; `codev check deploy` answers "deployed". SPIR and ASPIR move `verify` ahead of the
merge: `pr` approved → `verify` (check the PR's head running: `afx dev`, or install the head) →
`verify-approval` (or `porch verify --skip`) → `protocol complete` → the same head-bound merge
task every protocol gets.

- **Pros:** removes the writer that strands records rather than adding a second path for it;
  meets every constraint in the brief without new machinery for post-merge state; one terminal
  shape for all six protocols; the builder is done at the merge, so cleanup right after is
  natural; for fork contributors the maintainer's merge carries the full record when porch
  finished first, and readers derive the rest from the forge when it did not.
- **Cons:** SPIR/ASPIR's verify is no longer "after the merge": in this repository the owner
  today installs `main` after the merge and approves verify there (spir-1951, -1963, -1647
  threads); under (a) the same check runs on the PR's head before the merge. A problem found
  only after the merge (in the deployed environment) is a new issue, not a reopened gate.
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

These hold under (a); items 1–5 and 7–9 hold unchanged if the owner picks (b) for verify.

1. **The gate's PR.** The gate record (`GateStatus` in porch's types) gains `pr: <number>`: the PR
   the gate decides, written by porch when it requests any gate while the project has a PR on
   record (the last `pr_history` entry). Porch refuses to request a gate named `pr` with no PR on
   record and prints the `porch done --pr` command. A legacy record without `pr` is tied, for the
   `pr` gate only, to the last `pr_history` entry; with neither, it is shown as today with
   `(no PR on record; porch repair checks it)`.
2. **Display rule (every reader).** A gate that is `pending` with `requested_at` is **waiting**
   unless a successful forge read of its PR says it is closed, or merged after the gate was
   requested (a gate requested after the merge — legacy post-merge verify — stays waiting). Waiting with a
   failed read is shown with `PR state not checked: <reason>`. Not waiting is shown as
   `PR #N merged` / `PR #N closed` (panel, `afx status`, `porch status`) or hidden and counted
   (`porch pending`, with `--all` showing it).
3. **How each reader reads, cheaply.** The overview decides from the open-PR and recently-merged
   lists it already fetches; only a PR in neither costs one `pr-view`, cached for the list period
   and counted in the forge budget. The overview's builder record carries the result — the PR's
   number and its read state (`open`, `merged`, `closed`, or `not checked` with the reason) — in
   the shared overview types, and `blocked`, `blockedGate`, `blockedSince` and `prReady` derive
   from it, so VS Code, the dashboard and the panel need no rule of their own. `afx status` uses
   the overview's answer when Tower is up and one `pr-view` per such gate when it is not. `porch
   pending` and `porch status` make one `pr-view` per gate left after the file-only filter, a few
   at a time, and cache nothing between runs.
4. **The merge task.** Handed by `porch next` once the final record is written and pushed: it
   names PR N and head S (the local head, which must equal the pushed branch tip — otherwise porch
   says to push and hands no merge task), says to merge only on `codev check pr N` reporting
   `CLEAR` for head S, and gives the `pr-merge` command with `CODEV_PR_NUMBER=N` and the new
   optional `CODEV_PR_HEAD_SHA=S`. With `pr-merge` disabled (a fork contributor, a maintainer-only
   merge) the task says the PR is complete for review and that the project ends when the
   maintainers merge it; the architect is told the same.
5. **`pr-merge` presets.** With `CODEV_PR_HEAD_SHA` set: GitHub `--match-head-commit`, GitLab
   `--sha`, Gitea `head_commit_id`. Unset: unchanged. A hand-written override receives the
   variable and binds the head only if it uses it.
6. **SPIR/ASPIR `verify` before the merge.** Its task: check the PR's head running (`afx dev`,
   or an install of the head), then `porch done` (requests `verify-approval`), or
   `porch verify <id> --skip "reason"` (now allowed while the PR is open). After approval, porch
   writes `protocol complete` and hands the merge task of item 4. The `pr` gate's approval no
   longer means "merge now" for SPIR/ASPIR.
7. **After the merge.** `porch done --merged` writes nothing (S10). A porch write for a project
   whose PR on record reads merged still writes to the builder's branch and says it will not
   reach the base except through `porch repair` (S11). `porch next` on a project at its final
   record whose PR reads merged returns `complete` with no merge task.
8. **Base guard and push remote.** Porch refuses to commit when the checkout's current branch is
   the remote's default branch as git records it (`refs/remotes/<remote>/HEAD`); with no record it
   refuses and prints `git remote set-head <remote> --auto`. Porch pushes with `-u` to the
   branch's push remote by git's precedence (S13).
9. **`porch repair [--apply]`.** Dry-run by default. Scope: every project in the checkout's
   `codev/projects/` whose phase is not terminal and whose PR — from the file, else from the forge
   by the project's `builder/<protocol>-<id>` branch, accepted only when exactly one merged PR
   matches — is merged per the forge. For each, the source of the repaired file, in order: the
   newest `status.yaml` on `origin/<that branch>` whose commit descends from the merged head
   (restored byte for byte, as #1228 did); else a porch-written terminal record: `phase:
   verified`, gates left as they are (no approval is invented), `context.repair` set to one line
   naming the PR, its merged time and the source, and for protocols with a verify phase
   `context.verify_skip_reason` set to `porch repair: no verify record reached <base>`. Everything
   else — open PRs, closed-unmerged, no PR found, several candidates, a read failure — is listed
   as left alone with the reason. `--apply` refuses on the base branch, writes only those files,
   commits them once, pushes the branch and opens one PR with `pr-create`; a human reviews and
   merges it.
10. **The ordering paragraph** ("Merge last"), identical in the six protocols' `protocol.md` in
   both trees: record the approval with `porch approve`; run `porch next`, which writes the final
   record and pushes it; wait for `codev check pr` `CLEAR` on that head; merge exactly the head
   porch names; your thread's last entry goes in before the merge too; after the merge, porch
   records nothing that reaches the base. The phase prompts (`pr.md` for BUGFIX/AIR, `review.md`
   for PIR/SPIR/ASPIR/MAINTAIN, SPIR/ASPIR's verify text, the builder prompts) and both roles
   agree with it: the architect relays the human's approval and the builder merges the head porch
   names; no role sends "please merge"; no text names `porch done --merged`; SPIR/ASPIR builders
   report "complete, merged, ready for cleanup" like everyone else.
11. **Follow-on PR (interim rule; full form is #2167).** A gate decides the PR it
   was requested for. A PR opened later in the same project has no porch gate: it is never shown
   under an earlier gate or with that gate's age; its wait shows as the open PR it is (the Work
   view's PR rows), the builder records it with `porch done --pr`, and the architect brings it to
   the human as a merge word like any PR.

## Open Questions

**Critical (the owner decides at `spec-approval`)**

1. **(a) or (b) for SPIR/ASPIR's verify?** Under (a) the human verifies the PR's head before the
   merge and nothing is written after it; under (b) verify stays after the merge and porch opens a
   records PR for it. Everything else in this spec is the same either way. If the owner picks (b),
   contract 6 is replaced by the records PR of Approach 2 and S9 is restated for it before the
   plan.

**Important (shape the design; recommendation given)**

2. **Should `porch repair --apply` open the PR itself?** Recommended yes (`pr-create`): the human
   asked by typing `--apply`, and a PR is reviewed before anything reaches the base.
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
4. Legacy post-merge verify: `verify-approval` requested after #N merged → still waiting.
5. Overview call count: #N in the fetched open list → 0 extra calls; in neither list → one
   `pr-view`, then 0 within the list period.
6. `porch pending`: 3 gates (open, merged, unreadable) → one listed, one hidden and counted, one
   listed with the not-checked note; `--all` lists all three.
7. Legacy gate with no PR anywhere → listed with `(no PR on record; porch repair checks it)`.

**Ordering and records (unit + scratch-repo end to end)**

8. `pr` gate request with empty `pr_history` → refused with the `--pr` command; with a PR on
   record → the gate carries `pr: N`.
9. Merge task after the last approval names N and the pushed head S; an unpushed local commit →
   no merge task, "push first".
10. Each `pr-merge` preset with and without `CODEV_PR_HEAD_SHA` produces the expected command
   (GitHub can be checked against `gh`'s argument parsing; GitLab/Gitea by script text).
11. End to end in a scratch repository with a local bare remote and forge concepts overridden by
   local scripts (merge = `git merge --no-ff` of the named head into the bare base, refusing any
   other head): BUGFIX, AIR, PIR, MAINTAIN, SPIR, ASPIR each run to the merge; the base's
   `status.yaml` is terminal with the last gate approved, and no commit follows the merge.
   A push after porch's head → the fake forge refuses the merge.
12. `porch done --merged N` → exit 0, nothing written, the notice.
13. A porch write after the PR reads merged → written to the branch, with the notice.
14. Base guard: a checkout on the default branch with the only copy of a project → `porch approve`
   refuses, no commit; no `refs/remotes/origin/HEAD` → refusal with `git remote set-head`.
15. Push remote: `branch.<b>.pushRemote=fork` → porch pushes to `fork`; nothing configured →
   `origin`.

**Repair (fixtures + this repository, read-only)**

16. Dry-run on fixtures covering: a remote branch holding a newer record (byte-for-byte), no
   branch (synthesised record), SPIR with no verify record, open PR, closed-unmerged, no PR found,
   two candidate PRs, a forge read failure — each listed with the right outcome; nothing changes.
17. Dry-run on this repository → lists the stranded projects; `git status` clean, no ref moved.
18. `--apply` on the base branch → refused; on a scratch branch → only listed `status.yaml`
   files change, one commit, PR opened through the (faked) `pr-create`.

**Text**

19. A check that the "Merge last" paragraph is byte-identical across the six protocols in both
   trees, and that no framework file names `porch done --merged` or tells a builder to merge
   before porch's merge task.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| The owner wants verify after the merge | Medium | High (changes contract 6) | Open Question 1 at the gate; (b) is specified as the drop-in for that one case |
| A human merges in the forge's web UI before porch's final record | Medium | Low | Readers derive from the forge (no false row); porch warns on later writes; `porch repair` carries records when wanted |
| Forge unreachable makes true asks look uncertain | Medium | Low | Never hidden on missing evidence; the reason is shown |
| Extra forge calls strain the overview budget | Low | Medium | Reuse of lists already fetched; at most one cached `pr-view` per uncovered gate; counted in the Spec 1647 budget |
| Base guard blocks a workflow that ran porch on `main` | Low | Medium | Clear refusal naming the branch; such writes already land on `main` unreviewed, which the brief forbids |
| Clones without `origin/HEAD` refuse every porch write | Low | Medium | One-line fix printed; clones set it by default |
| `--pr` now required before the `pr` gate annoys builders | Medium | Low | The refusal prints the exact command; the prompts put it in the PR step |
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
