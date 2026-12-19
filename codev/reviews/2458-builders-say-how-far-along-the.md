# Review: Builders say how far along they are, in steps of ten percent, and every list of builders shows it

## Summary

A builder now records its own estimate with `porch progress <id> <percent>` (0, 10, … 100). The
figure goes in a file of porch's own that is never committed. It shows as plain text, `40%`, in
`afx status`, the workspace page, the Tower page, the VS Code sidebar and `afx machine agents`, and
in the header of each message the builder sends its architect. Wherever a person used to see the
percentage computed from the phase, they now see the builder's own figure, and the workspace
page's bar is gone. There were five phases: record, readers, pages, header, instructions.

**What gets worse.** The computed figure (an even split of the protocol's phases) is no longer
shown to anyone. A builder that has not set an estimate shows nothing, where it used to show a bar
and `N%`. The workspace page loses its bar. The computed `progress` stays on the wire, for older
Towers and for the Stream Deck, which keeps its bar. A builder → architect header grows by up to
8 bytes. So a frame that was just under the 256-byte bracketed-paste threshold can now go by
bracketed paste.

## Spec Compliance

- [x] `porch progress <id> <p>` writes `local/estimate.json` with the value and its time for each
      of the eleven values, and refuses any other value with exit 1, writing nothing (Phase 1,
      `spec-2458-porch-progress.test.ts`).
- [x] After a write, `git status --porcelain` is empty, `HEAD` and the pushed tip are unmoved, and
      nothing is committed. This also holds after the final record. Both are pinned with real git
      and a bare origin (Phase 1).
- [x] `codev check worktree` counts the figure neither as uncommitted nor as a keep-list file
      that would be lost. `afx cleanup` names no reason for it and does not copy it. The
      `excluded` count is unchanged. Both are pinned (Phase 1, `check-worktree.test.ts`,
      `air-1950-keep-files.test.ts`).
- [x] `porch progress` never changes `status.yaml`, and no porch command requires a figure
      (Phase 1).
- [x] The shared reader returns `{ estimate, setAt }` for a valid file. It returns `null` for a
      missing, oversized or unparseable file, a directory, a figure outside the eleven, or a
      `setAt` that is missing, not a string, zoned or impossible. It never throws (Phase 1,
      `spec-2458-builder-estimate.test.ts`).
- [x] The Tower-to-Tower rule refuses `45` and `110` alike, and accepts `null` and an absent
      field. The integer rule gains `step`, and every other integer rule is unchanged (Phase 2,
      `peer-reads.test.ts`).
- [x] `afx status` has an **Estimate** column (`40%` / empty), and `--json` has `estimate` and
      `estimateSetAt` (both `null` when unset), with or without Tower (Phase 2,
      `spec-2458-status-estimate.test.ts`).
- [x] The overview, machine and peer reads carry `estimate`. An older Tower's read, which has no
      such field, still checks and shows nothing (Phase 2).
- [x] The workspace page row shows `40%` as plain text, with no bar. It is empty when unset and
      shows `100%` at 100, and screen readers hear "Builder's estimate" (Phase 3,
      `BuilderCard.test.tsx`, browser suite).
- [x] The Tower page row shows `40%` inside the phase's own nowrap span, nothing when unset.
      Screen readers hear "builder's estimate" (Phase 3, `MachineTreeView.test.tsx`, browser
      suite).
- [x] At 390 px, a row with a figure is exactly as tall as the same row without one, on both
      pages. The browser suite pins this at phone width first, then desktop (Phase 3,
      `spec-2458-estimate-workspace-rows`, `spec-2458-estimate-tower-rows`).
- [x] The VS Code sidebar row's description starts with `40%`. Its tooltip says `Estimate: 40%`,
      and no row or tooltip shows the computed figure. Its accessibility label says "builder's
      estimate 40%" (Phase 3, `builder-row.test.ts`, `architect-tree.test.ts` and its snapshot).
- [x] `afx machine agents` prints the figure in the builder line when set and no percentage when
      unset (Phase 2, `spec-2458-machine-render.test.ts`).
- [x] A builder with a figure sends `### [BUILDER <id> MESSAGE · 40% → <to> | <time>] ###` to its
      architect. Without one, the header is byte for byte today's. Raw, cross-workspace and
      non-builder frames are unchanged, and the frame stays three lines (Phase 4,
      `message-format.test.ts`, `tower-routes.test.ts`).
- [x] The delivery check's `echoNeedle`, `submitEvidence` and `framesLeftOnLine` work on a header
      with the figure (Phase 4, `bugfix-1573-delivery-verification.test.ts`,
      `bugfix-2427-not-submitted.test.ts`).
- [x] The web conversation parser gives the same sender name for old and new headers (Phase 4,
      `messages.test.ts`).
- [x] Both trees say when to set the figure: the builder role, the shared phase fragment, the
      spawn prompts and the porch skill (Phase 5, `spec-2458-estimate-text.test.ts`,
      `spec-2458-estimate-fragment.test.ts`).
- [x] `BuilderCard`, `machine-render`'s builder line and `builderRowTooltip` no longer read
      `progress`, each pinned by a source test. Stream Deck's bar is the stated exception
      (Phase 3).
- [x] The page-row browser tests are in `PEERS_SUITE`, which `dashboard-e2e.yml` runs (Phase 3).
      The workflow was dispatched once, on 766c32511 (the code of 7a9485b78), as run 50365691159,
      and the run is named in the PR. The step holding both estimate suites passed. The run's one
      failing step is two `spec-2296-notifications` tests, which fail on main since #2454 (#2473)
      and fail the same way on branches without this change.

### Gate pictures

In `codev/reviews/2458-builders-say-how-far-along-the/`, phone width (390×844) first, then
desktop (1600×900). They come from the two estimate browser suites' route-mocked rows on
throwaway Towers (never 4100). In every row, the computed `progress` is 55.

- **main** (`main-*.png`): the installed build, stamped with `origin/main` 52a4f50b7 and nothing
  uncommitted. Its rows look the same whatever a builder has said: the workspace page draws the
  computed bar and `55%` (clipped at 390px), and the Tower page shows the phase alone.
- **this build** (`spec-2458-*.png`): `-set-unset-100` shows 40%, unset, 100% and an older
  Tower's row together; `-unset` shows every row unset, and `-set` shows the figures. Rows are
  the same height in both.

## Deviations from Plan

- **Spec, corrected during the plan review.** `porch progress` resolves the project as every
  porch command does (`findStatusPath`). From the main checkout, that is the builder worktree
  holding the project, not main's copy. The spec now says so, and a test pins it.
- **Phase 1.** The lib tests live in `packages/codev/src/__tests__/`, by repo convention. The
  `codev check` import audit (`imports.test.ts`) now allows `isPorchLocalState` from
  `keep-list.ts`.
- **Phase 2.** The machine shape tests are in `apps/web/__tests__/machine/reportShapes.test.ts`,
  not `machineReads.test.ts`. Two existing tests that pinned `afx status` columns by index
  (air-1893, spec-1229) moved by one column.
- **Phase 3.** The VS Code cockpit harness (`apps/vscode/scripts/cockpit-harness/`) was changed
  along with the removed bar: its fleet seeds two estimates, scenario 17 checks the cell's drawn
  and spoken text, and the track-contrast check is gone. It was only syntax-checked
  (`node --check`), not run, because it needs its own Tower and VS Code.
- **Phase 4.** In the `tower-routes` tests, the real `loadStoredBuilderIdentities` reads the test
  DB file rather than the in-memory DB. So the identity step there falls back to parsing the
  directory name, which is what production does for numeric names. `isArchitectSenderId` was
  pulled out of `senderHeaderLabel`, so that Tower's skip and the header label agree on who is
  not a builder.
- **Phase 5, beyond the plan.**
  - The verify task is built by `verifyTaskDescription`, not `buildPhasePrompt`, and would have
    missed the fragment. It now ends with it too, through `withEstimateFragment`, because the
    spec says every phase task.
  - The other once-phase tasks first carried the fragment before their checks and the
    `porch done` line. After the PR review's second round, `handleOncePhase` builds the task from
    `composePhasePrompt` and ends the whole task with the fragment, as the plan says. A test drives
    `next()` and checks the returned task.
  - The afx skill (four copies) now names the **Estimate** column in its `afx status` paragraph.
  - The spawn-prompt sentence is on a line of its own. My first version extended the existing
    Notifications line, and the Spec 1280 deletion guard refused that.
  - `release` has no spawn prompt, so there was nothing to change there.
- **Review phase.** Fixed one misplaced doc comment: in `status.ts`, `estimateCell` sat between
  `gateCell` and its doc comment. After the PR review, `MachineBuilderRow.estimate` became
  optional (`estimate?: number | null`), not the spec's literal `number | null`. That matches the
  page's validator and reader, and how the repository types other fields an older Tower lacks.
  Tower still always sends it.
- **At the gate: two CI failures the porch checks did not run.**
  - `apps/vscode/src/workspace-views/webview/__tests__/WorkApp.test.tsx` pinned the removed bar
    by its inline width (`[style*="width"]` = `40%`). It now checks the builder's figure and that
    the cell has no bar and no inline style. Porch's `tests` check runs only `packages/codev`,
    and my grep for the bar's class names could not find a pin by inline style.
  - `skill-refresh.test.ts` failed on the PR's merge with main, because main's #2464 changed the
    afx skill after my last merge. `origin/main` is merged again and the hashes regenerated, as
    the standing order says.

## Consultation Feedback

The configured reviewers are Codex and Claude (`.codev/config.json` `porch.consultation`), so no
Gemini review ran. ASPIR runs no review per plan phase. The PR rounds are recorded as they
happen.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: The reader returned only a number, but `porch status` and `afx status --json`
  need `setAt` → **Addressed**: the reader returns `{ estimate, setAt } | null`, valid only as a
  whole. A zoned, impossible or missing `setAt` voids the record.
- **Concern**: The peer rule accepted every integer from 0 to 100, 45 included →
  **Addressed**: the integer rule gains an optional `step`, and the estimate's rule is
  `max 100, step 10`, so 45 fails as 110 does.
- **Concern** (optional): Drop `estimateSetAt` from `afx status --json` → **Rebutted**: it is
  the one machine-readable place to judge freshness, since staleness is out of scope, and it
  costs no new path.

#### Claude (COMMENT)
- **Concern**: The default-branch refusal was a new rule → **Addressed**: cut. Porch's base
  guard belongs to its commit path, which `porch progress` never enters.
- **Concern**: A file the agent can write reaches the `### [...] ###` framing → **Addressed**:
  only the validated integer is put in the frame, formatted by Tower. Tests cover `"40] ###"`, a
  newline payload and 45.
- **Concern**: The browser suite's config was not named → **Addressed**: `PEERS_SUITE`, already
  a step of `dashboard-e2e.yml`.
- **Concern**: The framing path has no worktree in hand → **Addressed**: the builder record, then
  the pages' own project-folder resolution, shared as `findProjectFolder`.
- **Concern**: `estimateSetAt` is barely read, and nothing marks a figure as stale →
  **Addressed** (stated): staleness is out of scope, and the time is kept and shown.
- **Concern** (minor): The VS Code snapshot was not named, and one criterion was a vague grep →
  **Addressed**: the snapshot is named, and the criterion became three named source pins.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `findStatusPath` searches `.builders/*` first, so a run from main writes into a
  worktree → **Addressed**: the spec now states that resolution, and a test pins it.
- **Concern**: The plan used `visually-hidden`, but the CSS adds `builder-visually-hidden` →
  **Addressed**.
- **Concern**: One browser file cannot run half in one suite and half in another →
  **Addressed**: two files, one per page.

#### Claude (COMMENT)
- **Concern**: Two sibling nowrap spans can still wrap between them → **Addressed**: the figure
  goes inside the phase's own span.
- **Concern**: `findProjectFolder` must keep the `status.yaml` condition → **Addressed**: stated
  as its contract, and the behaviour is unchanged.
- **Concern**: `projectIdForWorktree` should be fed from `loadStoredBuilderIdentities` →
  **Addressed**.
- **Concern**: The `excluded` count, the `afx cleanup` functions, the `vscode-theme.css`
  `.progress-bar` rule and `buildPhasePrompt`'s three return paths →
  **Addressed**: each is pinned or changed, and `buildPhasePrompt` wraps `composePhasePrompt`.
- **Concern** (smaller): One `senderName` regex, the `header` doc comment, leaving
  `porch status --json` alone, and the empty Estimate cell → **Addressed**: all taken.

### PR Review (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `dashboard-e2e.yml` has not been dispatched, and the PR names no run →
  **Addressed**: dispatched once after this round's fixes, on 766c32511, and named in the PR (run
  50365691159). The estimate suites passed. Its only failure is #2473 (two `spec-2296`
  notification tests broken on main by #2454), which fails the same way on two other branches.
- **Concern** (non-blocking): The cockpit harness was only syntax-checked → **N/A**: it is
  disclosed, and it needs its own Tower and VS Code.

#### Claude (APPROVE)
- **Concern**: The dashboard-e2e run is not named yet → **Addressed** (as Codex).
- **Concern**: The harness was not run, and its `slice(0, 4)` id match is tight → **Rebutted**:
  the fixture's ids are four characters (`#101`), so the slice is the whole id. It is noted for
  the next real run.
- **Concern**: `MachineBuilderRow.estimate` is required in the type but optional in the validator
  → **Addressed**: the type is now optional (see Deviations).
- **Concern**: A dead `/^-\d/` disjunct in the `porch progress` positional filter →
  **Addressed**: removed.
- **Concern**: The workspace page column is still headed "Progress" → **N/A** here: the spec
  names that column, and it is raised with the architect at the gate.
- **Concern**: `porch progress 45` with no detectable project reports the project error →
  **Addressed**: the figure is checked first, with a new test.
- **Concern**: Two trailing "and"s in the afx skill sentence → **Addressed** in all four copies,
  and the hashes were regenerated.

### PR Review (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: Ordinary once-phase tasks carry the estimate section before their checks and the
  `porch done` line, so they do not end with it as the plan requires → **Addressed**:
  `handleOncePhase` builds from `composePhasePrompt` and ends the whole task with the section. A
  test drives `next()` and checks the returned task. It fails against the old order.

#### Claude (APPROVE)
- **Concern**: The cockpit harness is still unrun → **N/A**: disclosed. The reviewer found
  scenario 17 and its fixture consistent.
- **Concern**: The dashboard-e2e verdict is second-hand for a reviewer without a shell →
  **N/A**: the run and the two comparison runs are linked for the architect to check at the
  gate.
- **Concern**: The "Progress" heading → **N/A** here: raised at the gate.

### PR Review (Round 3)

#### Codex (APPROVE)
- No concerns raised.

#### Claude (APPROVE)
- **Concern** (non-blocking): `builderEstimateFor` adds a synchronous read-only open of the global
  DB (`loadStoredBuilderIdentities`) and a `readdir` to the builder → architect send path →
  **N/A**: it is one read-only open per such message, through the same reader the overview uses
  on every build. It is wrapped in `try`, so it never holds or refuses a message. It is left as
  it is, so that the header and the pages share one resolution.
- **Concern** (non-blocking): The cockpit harness is still syntax-checked only → **N/A**: the
  reviewer read it against the implementation and found it consistent.

Both round-3 lanes warned that the working tree changed during the review. The four paths named
are main's gate pictures, which I copied into the review folder while the lanes ran. Neither lane
wrote them.

## Lessons Learned

### What Went Well

- The architect settled three design questions before the spec was written: the computed
  figure, where the record lives, and where the header carries it. So neither review round had
  to reopen the design.
- Keeping the record out of git (`local/` with its own `.gitignore`) removed a whole class of
  problems: no CI re-runs, no commits on main, no head moved after the merge task. Tests with
  real git and a bare origin pin this, not mocks.
- Sharing `findProjectFolder` between discovery and the header means the page and the message
  cannot disagree about whose figure it is.
- Writing the browser tests phone width first turned up a pre-existing fault (below) before the
  gate, not at it.

### Challenges Encountered

- **The Spec 1280 deletion guard.** The first spawn-prompt edit extended an existing line, and
  the guard refused it. Putting the sentence on its own line made it a pure addition, with no
  re-baseline.
- **Finding every phase task.** `buildPhasePrompt` was the obvious place for the fragment, but
  the verify task is built elsewhere. A grep of the task builders in `next.ts` found it.
- **Skill hashes after a merge.** Merging `origin/main` moved the skills, so
  `shipped-skill-hashes.ts` was regenerated, not hand-merged.
- **A fresh worktree** needed `pnpm install --offline` and a build of the workspace packages
  before vitest would load.

### What Would Be Done Differently

- Grep for every builder of porch's task text when the plan is written, not during Phase 5, so
  the verify task is in the plan.
- Check whether a guard covers a file before editing it.

### Methodology Improvements

- The installed `porch` lags the branch, so this project's own `porch progress` had to run from
  the branch build (`node packages/codev/bin/porch.js`). In this repository the `codev/` copies
  of the role and spawn prompts take effect at the merge, while the installed porch gains
  `progress` only at the next install. Builders spawned in between are told to run a command
  their porch does not have. Nothing blocks on it, but the merge and the install should be close
  together.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, Porch, "State: `status.yaml`": a new paragraph on
  porch's never-committed state. It covers the `checks/` and `local/` folders, `porch progress`,
  `readEstimate`, `isPorchLocalState` in the keep list, the readers, and the computed `progress`
  that stays on the wire.
- Routed: cold — `codev/resources/arch.md`, Message Delivery, "Sender attribution" (Phase 4): a
  builder's estimate rides in its header. The paragraph covers how Tower reads it, why the
  framing cannot be forged, which frames carry none, and why the delivery check is unchanged.
- No hot-tier change. The facts concern porch's local state and one header field, and the hot
  rule that matters here (route every message writer through the inbox and gate) is unchanged.

## Lessons Learned Updates

- Routed: cold — Protocol Orchestration — [From 2458] "Every phase task" is more than one
  function: the verify task is built by `verifyTaskDescription`, outside `buildPhasePrompt`.
  Before claiming a change reaches every task porch hands out, grep `next.ts` for each
  `description:`.
  - Applies when: adding text or a rule to every porch task. Does not apply when: changing one
    phase's prompt file.
  - Came from: something that went right (the grep found it before the PR).
- Routed: cold — Testing — [From 2458] Porch's `tests` check runs one package, and CI tests
  the PR merged with the current main. Read `gh pr checks` on the PR's head before the gate:
  tests in other apps that pin what you removed, and hash-pinned files main changed since your
  merge, fail only there.
  - Applies when: a change removes UI or touches shipped skills. Does not apply when: CI
    already runs on every push and is read before each round.
  - Came from: something that went wrong (two CI failures found only at the gate).
- Routed: cold — Documentation — [From 2458] An edit to a baselined builder prompt passes the
  Spec 1280 deletion guard only as a pure addition. Put a new sentence on a line of its own.
  - Applies when: adding to a guarded spawn prompt. Does not apply when: making a deliberate
    rewrite that re-baselines.
  - Came from: something that went wrong (the first version failed the guard).

## Flaky Tests

- Not flaky, but failing for a reason outside this change:
  `packages/codev/src/agent-farm/__tests__/e2e/spec-2296-notifications.test.ts` lines 571 and 934
  fail in dashboard-e2e (the Machine Manager is not told of a stuck terminal or an answered
  request). They fail on main since #2454 changed the Machine Manager's waking rules, as tracked
  in #2473.
- `packages/codev/src/terminal/__tests__/ws-snapshot-e2e.test.ts`, "a fresh attach to a live
  alt-screen TUI receives a snapshot…": failed once with a 404 under load during an implement
  check run, and passed on re-run. Left running, not skipped. The architect was told.

## Follow-up Items

- **Pre-existing, not caused by this change:** at 390 px the workspace page's builder table is
  wider than the screen. On main the bar itself runs off the edge (`main-workspace-phone.png`). On
  this build the figure is in view and the Open button is clipped instead. On both, the title is
  cut to its first letter. Narrowing the Progress column does not give the title any room at this
  width.
- **Stream Deck:** whether its touch strip should drop the computed bar too. It shows no number
  and the issue does not list it, so it is unchanged here.
- **The cockpit harness** (scenario 17 and the theme scenario) has not been run since its update.
  Its next run on a machine with its own Tower and VS Code should confirm the new checks.
