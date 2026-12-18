# Plan: Builders say how far along they are, in steps of ten percent, and every list of builders shows it

**Specification**: [codev/specs/2458-builders-say-how-far-along-the.md](../specs/2458-builders-say-how-far-along-the.md)

## Executive Summary

The spec's chosen approaches, in five commits:

1. **The record.** `porch progress` writes `local/estimate.json` beside `status.yaml`, out of
   git; one shared reader validates it. Cleanup and the worktree check exempt porch's `local/`.
2. **The readers.** The overview, `afx status`, the machine and Tower-to-Tower reads, and
   `afx machine agents` carry `estimate`. The integer peer rule gains `step`.
3. **The pages.** The workspace page's Progress column becomes plain text with no bar. The Tower
   page shows the figure after the phase, and the VS Code sidebar shows it in the row's
   description. All three have browser or unit tests, phone width first.
4. **The header.** Tower puts the validated figure in the builder → architect frame. The web
   conversation parser learns it.
5. **The instructions.** A shared fragment that porch adds to every phase task, plus the builder
   role, the spawn prompts, the porch skill and the docs, in both trees.

Each phase uses only what an earlier one delivered. Phases 2–5 all read through phase 1's reader,
and the project-folder resolution that phase 2 extracts is reused by phase 4.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "estimate_record", "title": "porch progress and the estimate record"},
    {"id": "estimate_readers", "title": "The estimate in afx status, the overview and the machine reads"},
    {"id": "estimate_on_pages", "title": "The estimate on the workspace page, the Tower page and the VS Code sidebar"},
    {"id": "estimate_in_header", "title": "The estimate in the builder-to-architect message header"},
    {"id": "estimate_instructions", "title": "Builders told to set it: prompts, role, skill and docs"}
  ]
}
```

## Phase Breakdown

### Phase 1: porch progress and the estimate record

**Dependencies**: None

#### Objective

A builder can record its figure, and anything can read it back validated, without git ever seeing
it.

#### Files to Create / Modify

- **Create** `packages/codev/src/lib/builder-estimate.ts`. This is the one module every later
  phase imports. In `lib/`, so both `commands/porch` and `agent-farm` can import it, as they
  already do other `lib/` modules.
  - `ESTIMATE_VALUES` (0…100 in tens), `isEstimateValue(n)`.
  - `parseEstimateArg(text): number | null`: accepts only `/^(0|[1-9]0|100)$/`, so `040`, `4e1`,
    `40%` and `-10` are refused.
  - `PORCH_LOCAL_DIR = 'local'`, `ESTIMATE_FILE = 'estimate.json'`, and
    `estimatePath(projectDir)`.
  - `readEstimate(projectDir): EstimateRecord | null`, where
    `EstimateRecord = { estimate: number; setAt: string }`. It `stat`s first and treats a file
    over 1 KiB, or anything not a regular file, as `null`. It parses JSON and requires a plain
    object, `isEstimateValue(estimate)`, and a `setAt` matching the UTC instant pattern and naming
    a real time. It catches every error and returns `null`.
  - `writeEstimate(projectDir, value, now = new Date())`: makes `local/`, writes `local/.gitignore`
    (`*\n`) only when it is absent (as `checks.ts:489–494` does), writes
    `local/estimate.json.<pid>.tmp`, then `renameSync` to `estimate.json`.
  - The real-time check reuses the calendar test `peer/reads.ts` already has (`namesARealTime`).
    It moves to `lib/utc-instant.ts` (`isUtcInstant`), and both import it, so there is one
    definition of a real UTC instant.
- **Modify** `packages/codev/src/commands/porch/index.ts`:
  - `progress(workspaceRoot, projectId, value)` resolves the project with `findStatusPath`, as
    every porch command does. From the main checkout, that is the builder worktree holding the
    project, so the figure lands where the readers read it; inside a worktree, it is its own. An
    unknown project throws `Project <id> not found.` It then calls `writeEstimate(dirname(statusPath), …)` and prints
    `Estimate recorded: 40% (<setAt>)`.
  - The CLI `case 'progress'`: with one positional, it is the value and the id is auto-detected;
    with two, they are the id and the value. Anything else is a usage error naming the eleven
    values.
  - Added to `printHelp` and to `MUTATING_COMMANDS`, so Tower's views refresh.
  - `status()` (human output) prints `estimate: 40% (set <setAt>)` or `estimate: not set` after
    the phase line. `porch status --json` is left as it is, deliberately: the spec asks for the
    human line only.
- **Modify** `packages/codev/src/agent-farm/lib/keep-list.ts`: add
  `isPorchLocalState(path)`, true for `codev/projects/<one segment>/local` and anything under it,
  `/`-separated as the callers give it, and nothing wider.
- **Modify** `packages/codev/src/agent-farm/lib/keep-files.ts` (`listKeepCandidates`): drop
  `isPorchLocalState` paths from `all` before `files` and `excluded` are computed, so the
  `excluded` count (dependency and build output only) does not change.
- **Modify** `packages/codev/src/commands/check/worktree.ts` (`checkIgnored`): drop them from
  `matched`, so they fall into the "treated as regenerable" count. `afx cleanup`'s evaluation
  *is* this check (Spec 1448 shares it), and its keep copy is `listKeepCandidates`. So these two
  edits, and the two tests below, cover `afx cleanup` as well as `codev check worktree`.

#### Deliverables

- [ ] `porch progress` command, the shared reader and writer, the `porch status` line.
- [ ] The keep-list exemption for porch's `local/`.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] Each of the eleven values is written with a valid `setAt`. Every other value is refused with
      exit 1 and nothing written.
- [ ] In a real git repository, a write leaves `git status --porcelain` empty, `HEAD` unchanged,
      the remote unchanged and `status.yaml` byte-identical. This includes a write after a pushed
      "final record" commit.
- [ ] `codev check worktree` does not list the figure as uncommitted or as a keep-list file that
      would be lost. `listKeepCandidates` does not return it. A keep-list file beside it
      (`codev/projects/<p>/notes.txt`, ignored) is still kept. `listKeepCandidates`' `excluded`
      count is unchanged by `local/`.
- [ ] The reader returns the whole record or `null` across the spec's matrix and never throws.
- [ ] Build and the porch `tests` check pass.

#### Test Plan

- `packages/codev/src/lib/__tests__/builder-estimate.test.ts` (new):
  - `parseEstimateArg` over all eleven values and the refusals (`45`, `40%`, `-10`, `110`, `040`,
    `4e1`, `''`, `' 40'`).
  - `readEstimate` over: a valid file; a missing file; over 1 KiB; invalid JSON; an array;
    `estimate` 45, `"40"`, -10, 110 or missing; `setAt` missing, `1734500000`,
    `2026-12-18T16:20:00+02:00`, `2026-02-30T10:00:00Z`, `yesterday`; a directory at the path.
  - `writeEstimate`: content, `.gitignore` made once and not rewritten, no `.tmp` left behind, an
    existing file replaced whole.
- `packages/codev/src/commands/porch/__tests__/porch-progress.test.ts` (new). It uses the temp
  project fixtures the other porch command tests use and runs the exported `cli`, with
  `process.exit` stubbed as `skip-refresh`'s tests do:
  - both argument forms; an unknown project; every refusal writes nothing and leaves an existing
    file unchanged;
  - resolution: with the same project in `codev/projects/` and in `.builders/x/codev/projects/`,
    a run from the root writes the worktree's `local/estimate.json` and leaves main's folder
    untouched, matching `porch status`'s resolution;
  - down (60→30) and repeat (40→40, the time moves);
  - `status.yaml` byte-identical after a write; the `porch status` line set and unset.
  - **The git pin:** `git init --bare` for a remote, a clone on a feature branch with a committed
    and pushed `status.yaml`, then `porch progress`. Afterwards `git status --porcelain` is empty,
    `rev-parse HEAD` and the remote branch's ref are unchanged, and `git ls-files --others
    --exclude-standard` is empty. This is repeated after a further commit and push standing for
    porch's final record, the moment the merge task names a head. Local `file://` remote only,
    with no network.
- `packages/codev/src/commands/check/__tests__/check-worktree.test.ts`: a worktree with
  `codev/projects/9-x/local/{.gitignore,estimate.json}`. The `uncommitted` and `ignored` checks
  are both `ok`, and `keep` is empty. A sibling ignored keep-list file still appears in `keep`.
- `packages/codev/src/agent-farm/__tests__/air-1950-keep-files.test.ts`: `listKeepCandidates`
  omits `local/`, keeps the sibling, and reports the same `excluded` count with or without
  `local/` present.

### Phase 2: The estimate in afx status, the overview and the machine reads

**Dependencies**: Phase 1

#### Objective

Every read that lists builders carries `estimate`, and the two CLIs show it. The computed
`progress` stays in the wire formats and leaves `afx machine agents`' line.

#### Files to Create / Modify

- `packages/types/src/api.ts`: `OverviewBuilder.estimate?: number | null`, with a doc comment
  saying it is the builder's own estimate and not the computed `progress`.
- `packages/codev/src/agent-farm/servers/overview.ts`:
  - Extract `findProjectFolder(worktreePath, projectId): string | null` from the loop in
    `discoverBuildersWithStatus` (`overview.ts:957–977`), unchanged in behaviour. Its contract is
    the first entry of `<worktree>/codev/projects/` (in `readdirSync` order) that:
    - is a directory;
    - matches plainly, zero-padded or case-insensitively by key;
    - **holds a `status.yaml`** (a matching folder without one is passed over, as today).
    Discovery then calls it. Export it, along with `projectIdForWorktree`.
    (This is the page's resolution. Porch's own `findProjectInDir` matches only plain names; the
    zero-padded and keyed tests below exercise the page and header path, not porch's.)
  - `DiscoveredBuilder` gains `estimate: EstimateRecord | null`, read with `readEstimate` from the
    project folder found. The row gets `estimate: record?.estimate ?? null`, and soft rows get
    `null`.
- `packages/codev/src/agent-farm/commands/status.ts`:
  - `PorchState.estimate: EstimateRecord | null` (from `discoverBuildersWithStatus`, so it is read
    from disk whether or not Tower is up).
  - `renderBuilders` gets an **Estimate** column after **Phase** (width 9; `40%`, or an empty
    string when unset). The empty cell, rather than Phase's `—`, is the spec's "nothing at all
    when unset", deliberately.
  - `liveJson` gets `estimate` and `estimateSetAt`.
- `packages/types/src/machine-reads.ts`: `MachineBuilderRow.estimate: number | null`.
- `packages/codev/src/agent-farm/servers/machine-agents.ts` (`builderRow`):
  `estimate: builder.estimate ?? null`.
- `packages/types/src/peer-reads.ts`:
  - `PeerReadRule`'s integer arm becomes `{ kind: 'integer'; max: number; step?: number }`.
  - `PEER_READ_ESTIMATE_STEP = 10`.
  - `PeerAgentsBuilder.estimate?: number | null`, with the rule
    `{ kind: 'integer', max: PEER_READ_MAX_PROGRESS, step: PEER_READ_ESTIMATE_STEP, nullable: true, optional: true }`.
- `packages/codev/src/agent-farm/peer/reads.ts`:
  - `fitsLeaf` adds `(rule.step === undefined || value % rule.step === 0)`.
  - The agents mapping adds `estimate: b.estimate`.
- `packages/codev/src/agent-farm/commands/machine-render.ts` (`builderLine`): push
  `${b.estimate}%` only when `typeof b.estimate === 'number'`, and stop pushing `b.progress`.

#### Deliverables

- [ ] `estimate` in the overview row, `afx status` (table and JSON), the machine row, the peer
      read, and the machine-agents line.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] `afx status` shows the Estimate column. `--json` has `estimate` and `estimateSetAt`, `null`
      when unset, with Tower down.
- [ ] The peer rule refuses `45` and `110`, and accepts `null` and an absent field. Every other
      integer rule behaves as before.
- [ ] `afx machine agents` prints `40%` when set and no percentage otherwise. `--json` carries
      `estimate`.
- [ ] Build and the porch `tests` check pass.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/overview.test.ts`:
  - `discoverBuildersWithStatus` over a temp `.builders/` with a figure set, unset, a malformed
    file, and a soft worktree;
  - `findProjectFolder` with zero-padded (`0386-x`) and capital-keyed (`ENG-123-x`) folders.
- `packages/codev/src/agent-farm/__tests__/spec-2458-status-estimate.test.ts` (new). It follows
  `air-1893-status-live-state.test.ts`'s fixtures (temp workspace, mocked state db, Tower down):
  - the column header and cells, set and unset;
  - the JSON fields, set and unset.
- `packages/codev/src/agent-farm/__tests__/machine-agents.test.ts`: the row carries `estimate`.
- `packages/codev/src/agent-farm/__tests__/peer-reads.test.ts`:
  - the agents read carries `estimate`; `null` checks; an absent field checks (an older Tower);
  - on the answering side `boundRead` turns `45` and `110` into `null` (the rule is nullable, as
    `boundField` does for any nullable field);
  - on the asking side the page check refuses them;
  - the `count` and `progress` rules still accept 45.
- `packages/codev/src/agent-farm/__tests__/spec-2458-machine-render.test.ts` (new):
  `builderLine` set, `null`, absent, and the computed `progress` never printed.

### Phase 3: The estimate on the workspace page, the Tower page and the VS Code sidebar

**Dependencies**: Phase 2

#### Objective

The owner sees `40%` beside each builder on the phone, and nothing for a builder that has not said
one. The bar is gone.

#### Files to Create / Modify

- `packages/workspace-views/src/components/BuilderCard.tsx`:
  - The `builder-col-progress` cell renders
    `<span className="progress-pct"><span className="builder-visually-hidden">Builder's estimate </span>40%</span>`
    when `estimate` is a number, and an empty cell otherwise.
  - The bar, `pct`, `fillModifier` and the `progress` read are removed. Visible text is exactly
    `40%`, and a screen reader hears "Builder's estimate 40%".
- `packages/workspace-views/src/styles.css`:
  - Drop `.progress-bar`, `.progress-fill` and `.progress-fill--blocked`.
  - `.builder-col-progress` narrows to fit `100%` (about `width: 48px`).
  - Remove `.progress-pct`'s left margin.
  - The only visually-hidden rule in the package is scoped to the decisions view
    (`.decisions-visually-hidden`, `styles.css:1055`). Add `.builder-visually-hidden` with the
    same declarations, rather than borrow a class named for another view.
- `apps/vscode/src/workspace-views/webview/vscode-theme.css`: remove the `.progress-bar` rule
  (`:273`), which tints the bar's track for VS Code's Work view.
- `apps/web/src/machine/reportShapes.ts`: `isBuilderRow` gains
  `estimate: optional(nullOr(isNumber))`.
- `apps/web/src/machine/machineTree.ts`: `MachineBuilderNode.estimate: number | null`, from the row
  in `builderNode`.
- `apps/web/src/machine/MachineTreeView.tsx` (`BuilderItem`): the figure goes inside the phase's
  own span, the one existing `codev-machine-muted codev-machine-nowrap` span, never a sibling:
  `{builder.phase}{estimate !== null && <> · <span className="codev-machine-visually-hidden">builder's estimate </span>40%</>}`.
  The phase and the figure are then one unbreakable group, so the figure can never wrap onto a
  line of its own. The visible text is `implement 2 of 3 · 40%`, using the ` · ` the row already
  uses between its parts.
- `apps/web/src/machine/machine.css`: the page has no visually-hidden rule, so add
  `.codev-machine .codev-machine-visually-hidden`, with the declarations
  `.decisions-visually-hidden` uses.
- `apps/vscode/src/views/builder-row.ts`:
  - `builderRowTooltip` replaces `| Progress: ${b.progress}%` with `| Estimate: 40%` when set,
    and nothing when unset.
  - New `estimateText(b): string | null` (`'40%'` or `null`).
- `apps/vscode/src/views/architect-tree.ts` (`makeBuilderRow`):
  - The description is `[estimateText(b), withLaunchDescription(...)]` joined with ` · `.
  - `item.accessibilityInformation = { label: <label>, builder's estimate 40%, <rest of
    description> }` when set; left unset otherwise.
- `apps/vscode/src/__tests__/__snapshots__/architect-tree.test.ts.snap`: regenerated, with the
  diff reviewed line by line. It should show only `Progress: N%` going away and the figure
  arriving.
- `apps/vscode/scripts/cockpit-harness/cockpit-verify.mjs`: the checks reading `.progress-bar`,
  `.progress-fill` and `.progress-pct` read the new cell (text and accessible name) instead.
- Two browser test files, one per page, so each can sit in the config it needs:
  - `packages/codev/src/agent-farm/__tests__/e2e/spec-2458-estimate-workspace-rows.test.ts` (new)
    and `…/spec-2458-estimate-tower-rows.test.ts` (new), both added to `PEERS_SUITE` in
    `packages/codev/playwright.config.ts`. They run through `playwright.peers.config.ts`: a fresh
    Tower on a throwaway port with its own state and socket folders, never 4100, and already a
    step of `dashboard-e2e.yml`.
  - If the Tower page will not load under that config without a Machine Manager, the whole
    Tower-rows file moves to `MACHINE_MANAGER_SUITE` (`playwright.machine-manager.config.ts`,
    also already a workflow step).
  - Either way, no new workflow step is needed.

#### Deliverables

- [ ] Three surfaces render the figure, with accessible names.
- [ ] The bar is gone, and the cockpit harness and snapshot are updated.
- [ ] A browser test of both pages' rows, phone width first.
- [ ] Unit tests for each.

#### Acceptance Criteria

- [ ] Workspace row: `40%` as plain text, no `.progress-bar` in the DOM, an empty cell when unset,
      `100%` at 100, and the accessible name "Builder's estimate 40%".
- [ ] Tower row: `40%` after the phase, nothing when unset, and the accessible name says it is the
      builder's estimate.
- [ ] At 390×844 on both pages, a row with a figure has the same height as the same row without
      one, and the figure's line is the phase's line.
- [ ] VS Code: the description starts `40%`, the tooltip says `Estimate: 40%`, and nothing shows
      the computed figure.
- [ ] `BuilderCard`, `machine-render` and `builderRowTooltip` no longer read `progress`. A grep of
      those three files pins it.
- [ ] Build and the porch `tests` check pass. The workspace-views, web and vscode suites for the
      touched files pass.

#### Test Plan

- `packages/workspace-views/src/__tests__/BuilderCard.test.tsx`: set, unset (soft, and an older
  Tower's row with no field), 100, no bar element, and the accessible name via
  `getByText`/`toHaveAccessibleName`-style queries.
- `apps/web/__tests__/machine/machineReads.test.ts`: the shape accepts `estimate` as a number,
  `null` or absent, and rejects a string.
- `apps/web/__tests__/machine/machineTree.test.ts`: the node carries it.
- `apps/web/__tests__/machine/MachineTreeView.test.tsx`: the text after the phase, nothing when
  unset, the accessible text.
- `apps/vscode/src/__tests__/builder-row.test.ts`: the tooltip set and unset; `estimateText`.
- `apps/vscode/src/__tests__/architect-tree.test.ts`: the description and accessibility label set
  and unset, plus the snapshot.
- **Browser** (`spec-2458-estimate-workspace-rows.test.ts`, `spec-2458-estimate-tower-rows.test.ts`).
  They route-mock `/api/state`, `/api/overview`,
  `/api/machine`, `/api/machine/agents`, `/api/machine/decisions` and `/api/machine/usage`, as
  `spec-2178-profile-labels` and `spec-2045-machine-view` do. The data is three builders, with
  estimate 40, `null` and 100, and long titles. At **390×844 first**, then 1600×900:
  - each page: the visible text, no bar, the accessible names;
  - each page: the bounding-box height of the 40 row equals the same row served with
    `estimate: null`, and the figure's `y` equals the phase's `y` (Tower page);
  - screenshots go to `SPEC_2458_SCREENSHOT_DIR`, for the gate.
- Run locally against a trial Tower only (`TOWER_TEST_PORT` set; the config refuses otherwise),
  and only with the 1-minute load under 30.

### Phase 4: The estimate in the builder-to-architect message header

**Dependencies**: Phases 1 and 2 (`readEstimate`, `findProjectFolder`, `projectIdForWorktree`)

#### Objective

The architect sees the builder's figure on every message it sends, with no change to delivery.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/utils/message-format.ts`:
  - `formatBuilderMessage(builderId, toAgent, message, fileContent?, raw = false, estimate?: number | null)`
    adds ` · ${estimate}%` after `MESSAGE` only when `isEstimateValue(estimate)`. Any other value,
    `null` or `undefined` gives today's header.
  - The doc comment states that only the validated integer reaches the frame.
- `packages/codev/src/agent-farm/servers/overview.ts`: new
  `builderEstimateFor(workspacePath, builderId): number | null`. It never throws; any miss
  returns `null`. It uses exactly the inputs discovery uses:
  1. `getBuilder(builderId, workspacePath)` gives the worktree;
  2. `loadStoredBuilderIdentities(workspacePath).get(worktree)` gives the stored identity
     (`overview.ts:836`, the same map discovery reads), never a hand-built object;
  3. `projectIdForWorktree(basename(worktree), identity)`;
  4. `findProjectFolder`;
  5. `readEstimate`.
- `packages/codev/src/agent-farm/servers/tower-routes.ts` (`formatMessageForTarget`): only the
  builder → architect line (`isArchitectTarget && from`) passes
  `builderEstimateFor(sender.workspace, from)`. It is skipped when the sender is an architect
  (`from === 'architect' || from.startsWith('architect')`), when the workspace is
  `UNKNOWN_SENDER_WORKSPACE`, and when the send is raw. Every other branch is unchanged.
- `apps/web/src/conversation/model/messages.ts` (`senderName`): one regex,
  `/ (INSTRUCTION|MESSAGE)(?: · \d{1,3}%)?$/`, so the figure is stripped only after
  `MESSAGE`/`INSTRUCTION`, and a label like `REMOTE, your Tower · …` is never shaved. `AfxMessage`
  is unchanged, and `header` keeps the figure verbatim; nothing renders `header`. The doc comment
  on `header` names the figure.
- `codev/resources/arch.md` (Agent Farm Internals, the frames paragraph): the builder frame's
  optional figure, its source, and the three-line invariant still holding.

#### Deliverables

- [ ] The figure in the header, read by Tower.
- [ ] The web parser updated.
- [ ] The arch doc updated.
- [ ] The list of header readers recorded for the PR.

#### Acceptance Criteria

- [ ] `### [BUILDER <id> MESSAGE · 40% → <to> | <time>] ###` with a figure. Byte-for-byte today's
      header without one, or with a forged or invalid one. Three lines.
- [ ] Raw sends, architect senders, cross-workspace frames and pseudo-senders are unchanged.
- [ ] `echoNeedle`, `submitEvidence` and `framesLeftOnLine` work on the new header.
- [ ] The web parser gives the same `from` for old and new headers.
- [ ] Build and the porch `tests` check pass. The web conversation tests pass.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/message-format.test.ts`:
  - exact headers for 0, 40, 100, `null`, `undefined`;
  - 45, `NaN`, `'40'` give today's header;
  - the line count is 3.
- `packages/codev/src/agent-farm/__tests__/tower-routes.test.ts`: through `handleRequest`
  `POST /api/send`, as its existing send tests do, with a mocked global db row for the builder and
  a temp worktree holding the figure. The stored `formattedMessage` header carries `· 40%`.
  Further cases:
  - a malformed, missing, `"40] ###"` or newline-payload file gives today's header;
  - an `architect:main` sender, a raw send, and a cron send are unchanged;
  - a zero-padded project folder works (the same resolution as the page).
- `packages/codev/src/agent-farm/__tests__/bugfix-1573-delivery-verification.test.ts`:
  `echoNeedle` and `submitEvidence` on a header with `· 40%`.
- `packages/codev/src/agent-farm/__tests__/bugfix-2427-not-submitted.test.ts`:
  `framesLeftOnLine` recognises a stranded frame with the figure.
- `apps/web/__tests__/conversation/messages.test.ts`:
  - `senderName('BUILDER builder-x MESSAGE · 40%')` is `builder-x`;
  - a full frame with the new header parses with the right `to` and `time`;
  - the `REMOTE, your Tower · …` header is unchanged.

### Phase 5: Builders told to set it — prompts, role, skill and docs

**Dependencies**: Phase 1 (the command exists)

#### Objective

Every builder is told when to set its figure, in both trees, through framework files that
resolve at runtime.

#### Files to Create / Modify

- **Create** `codev-skeleton/protocols/progress-estimate.md` and
  `codev/protocols/progress-estimate.md`. They are identical: a short section,
  **Your estimate**, saying to run `porch progress {{project_id}} <percent>` when you start this
  phase and before every message to your architect. The figure is your own judgment of how much
  of the whole project is done, in steps of ten, and may go down; nothing blocks on it.
- `packages/codev/src/commands/porch/prompts.ts` (`buildPhasePrompt`): rename the current body
  `composePhasePrompt`. `buildPhasePrompt` becomes a wrapper that calls it and appends the
  fragment once, so all three return paths get it: no phase config (`:351`), a prompt file
  (`:418`), and the fallback (`:430`). The fragment is resolved through `resolveCodevFile`, with
  `{{project_id}}` substituted. If no tier has the file, nothing is appended.
- `codev/roles/builder.md`, `codev-skeleton/roles/builder.md`: in "Telling the architect things",
  one sentence before the table on setting the figure.
- The spawn prompts, `codev*/protocols/{air,aspir,bugfix,experiment,maintain,pir,research,spike,spir}/builder-prompt.md`
  (18 files): in "Notifications", "Before each, set your estimate: `porch progress <id> <percent>`."
  Each file is checked for its own wording first, and `release` is checked too.
- `.claude/skills/porch/SKILL.md`, `.codex/skills/porch/SKILL.md`,
  `codev-skeleton/.claude/skills/porch/SKILL.md`, `codev-skeleton/.codex/skills/porch/SKILL.md`:
  `porch progress [id] <percent>` in the command list, plus one short section.
- `codev/resources/commands/overview.md`, `codev-skeleton/resources/commands/overview.md`: the
  porch command list.
- `codev/resources/commands/agent-farm.md`, `codev-skeleton/resources/commands/agent-farm.md`:
  - the `afx status` column and example output, and the `--json` fields;
  - in `afx machine agents`, "progress" becomes "estimate".
- `packages/codev/src/lib/shipped-skill-hashes.ts`: regenerated with
  `pnpm --filter @cluesmith/codev generate-skill-hashes`, after merging `origin/main` (other PRs
  regenerate it today).

#### Deliverables

- [ ] The fragment in both trees, appended by porch.
- [ ] The role, the spawn prompts, the skills and the docs.
- [ ] Regenerated skill hashes.
- [ ] Tests.

#### Acceptance Criteria

- [ ] Every phase task porch hands out, for every protocol, ends with the fragment, with the
      project id substituted.
- [ ] Both trees carry identical fragments, the role line, the spawn-prompt line and the skill
      entry.
- [ ] The skill-hash test passes.
- [ ] Build and the porch `tests` check pass.

#### Test Plan

- `packages/codev/src/commands/porch/__tests__/spec-2458-estimate-fragment.test.ts` (new). It
  follows `hot-tier-injection.test.ts`, which already drives `buildPhasePrompt` over temp
  workspaces:
  - the fragment is appended on all three paths: a protocol with prompts, the fallback prompt,
    and a phase the protocol does not define (`!phaseConfig`);
  - `{{project_id}}` is substituted;
  - an override in `.codev/protocols/progress-estimate.md` wins;
  - nothing is appended when no tier has the file.
- `packages/codev/src/__tests__/spec-2458-estimate-text.test.ts` (new). In the style of
  `spec-1229-merge-last-text.test.ts:62`:
  - the two trees' `progress-estimate.md` are byte-identical;
  - each tree's builder role and all nine spawn prompts name `porch progress`;
  - all four porch skill copies list it.
- The existing shipped-skill-hash test.
- `grep -rn "porch progress"` across both trees, recorded in the review.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Porch's `tests` check runs the whole codev suite at each phase, and whole-suite runs need the architect's word | Certain | Medium | Ask once before the first implement `porch done`. Run each only with the 1-minute load under 30. Iterate on single named test files. |
| The Tower page does not load under the peers config | Medium | Low | Move the whole Tower-rows file to `MACHINE_MANAGER_SUITE`, which is already a workflow step. |
| The snapshot regeneration hides an unrelated change | Low | Medium | Review the `.snap` diff line by line. Only the tooltip's percentage and the description may change. |
| `isPorchLocalState` is too wide | Low | Medium | It matches exactly `codev/projects/<segment>/local`. The sibling keep-list file test pins it. |
| Moving `namesARealTime` breaks peer reads | Low | Medium | Pure move behind the same name, with the peer-read tests re-run in that phase. |
| The `origin/main` merge before the gate conflicts in `shipped-skill-hashes.ts` | High | Low | Never hand-merge it: take main's, then regenerate. |

## Documentation Updates

- `codev/resources/arch.md`: the builder frame's figure (phase 4). The record and `local/` folder
  go in the review's Architecture Updates.
- The command references for afx and porch, in both trees (phase 5). The porch skill, in four
  copies (phase 5).
- The builder role and spawn prompts, in both trees (phase 5).
