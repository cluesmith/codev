# aspir-2458 thread — builders report a progress estimate (issue #2458)

## 2026-12-18 — spawned, Specify

Spawned in strict ASPIR. No spec on main, so I am writing it. Architect brief received: keep to
the issue's design (say so before building around anything I find wrong); phone width first;
gate pictures of the workspace and Tower builder rows (set, unset, 100) beside main; one gate
message naming what gets worse, the header decision and the delivery check, and one
dashboard-e2e run on the gate head; regenerate the afx skill hash if I touch a skill.

Surveying porch state, the readers of the phase, and the send header first.

### Spec questions and the architect's rulings (2026-12-18)

The survey found three things the issue's design did not account for, and I asked before writing
around them:

1. A phase-computed `progress` is already on the rows: the workspace page's bar and `N%`, the
   `afx machine agents` line and the VS Code tooltip. Ruling: wherever a person sees a
   percentage it is the builder's own figure, plain text, nothing when unset; the bar goes. The
   field is named `estimate` everywhere (including `afx status --json`). The computed
   `progress` stays only in the wire formats that require it.
2. Writing the figure through porch's normal commit-and-push would commit and push on every
   message (CI re-runs, noise on main, the merge task's head moves). Ruling: a file of porch's
   own beside status.yaml, out of git like the check logs (`local/estimate.json`, `local/.gitignore`
   = `*`). Cleanup and the worktree check must not count it, and a write after the merge task
   changes nothing git sees; both get tests.
3. The header carries it in the sender part (`MESSAGE · 40%`), read by Tower. The delivery check
   is safe (it matches letters and digits only), and the frame stays three lines. Grep result:
   the only code parser is apps/web conversation messages.ts. arch.md and the afx command
   reference describe the frame.

Also noted: the Stream Deck keeps its computed bar (it shows no number and is not listed), and
the VS Code cockpit harness reads the removed bar, so it changes with it.

### Spec review and plan (2026-12-18)

Spec review, one round: codex REQUEST_CHANGES, claude COMMENT. All points taken:
- the reader returns the whole record `{estimate, setAt}` or null; an invalid `setAt` voids it;
- the peer integer rule gains `step` (45 fails like 110);
- the default-branch refusal is cut (porch's base guard is a commit-path rule);
- only the validated integer reaches the frame (a test with a hand-written `] ###` value);
- the browser test runs in the peers config (already a dashboard-e2e step);
- the header path reuses the page's worktree-to-project resolution;
- staleness is stated as out of scope.

Plan: five phases (record, readers, pages, header, instructions). Test runs follow the brief:
heavy runs only with the 1-minute load under 30, iterating on single named test files.

## Plan review, and Phase 1 (estimate_record)

Plan review: codex asked for changes on three points, claude commented on nine. All were taken:
- the figure goes inside the Tower row's phase span;
- the `findProjectFolder` contract is spelled out (it keeps the status.yaml condition);
- the header path is fed from `loadStoredBuilderIdentities`;
- the `excluded` count is pinned;
- the VS Code theme's `.progress-bar` rule is removed;
- `buildPhasePrompt` is wrapped, so all three return paths get the fragment;
- there are two browser files, one per page.

One correction was to the spec, not the plan. `porch progress` resolves the project as every porch command does (`findStatusPath`). From the main checkout, that is the builder worktree holding the project. A test pins it.

Phase 1 adds:
- `lib/builder-estimate.ts`;
- `lib/utc-instant.ts` (`namesARealTime`, moved unchanged out of the peer reads);
- `porch progress [id] <percent>` and the `porch status` line;
- `isPorchLocalState` in the keep list, used by `listKeepCandidates` (filtered before `excluded` is counted) and `checkIgnored` (where it falls into regenerable).

The git pins run with real git and a bare origin:
- a write leaves `status --porcelain` empty and HEAD and the pushed tip unmoved;
- so does a write after the final record.

Setup note: this fresh worktree needed `pnpm install --offline` and a build of the workspace packages before vitest would load.

## Phase 2 (estimate_readers)

Every builder list now carries `estimate`:
- the overview row (`OverviewBuilder.estimate`, null on soft rows, so Tower always sends it);
- `afx status`: an Estimate column after Phase (width 9, `40%`, empty when unset), and `estimate` / `estimateSetAt` in `--json`, read from the worktree with or without Tower;
- the machine row (`MachineBuilderRow.estimate`);
- the Tower-to-Tower agents read (`PeerAgentsBuilder.estimate`, optional and nullable).

The peer integer rule gains `step`. The estimate's rule is `max 100, step 10`, so 45 fails as 110 does. The answering side sends null for either; the asking side refuses the page. `progress` and the counts carry no step and still take 45.

`afx machine agents` prints the builder's figure after the phase phrase, and never the computed `progress`.

`findProjectFolder` is extracted from discovery unchanged (status.yaml condition kept) and exported with `projectIdForWorktree`, for the header in phase 4.

Existing tests that pinned `afx status` columns by index (air-1893, spec-1229) moved by one. The shared peer fixture now carries `estimate: 30` beside `progress: 40`, so machine-commands' line expects `30%` and no `40%`.

## Phase 3 (estimate_on_pages)

The three pages now show the builder's figure, and none shows the computed `progress`:
- **Workspace page** (`BuilderCard`, also VS Code's Work view): the Progress column is plain text, `40%`, empty when unset (never `0%`), with "Builder's estimate" hidden for screen readers. The bar, its fill modifiers and its CSS are gone. The column is narrowed from 120px to 48px, and VS Code's track tint is removed.
- **Tower page** (`MachineTreeView`): `implement 2 of 3 · 40%` inside the phase's own nowrap span, so the two never part; "builder's estimate" is hidden for screen readers. `isBuilderRow` takes `estimate` as number, null or absent; the tree node carries `estimate` (null for an older Tower).
- **VS Code sidebar**: the description starts with the figure (`40% · codex · 2 held`); the tooltip says `Estimate: 40%` in place of `Progress: N%`, and nothing when unset; `accessibilityInformation` reads "<label>, builder's estimate 40%, <rest>" when set.

Source pins: `BuilderCard.tsx`, `machine-render.ts` and `builder-row.ts` no longer contain `.progress`, each pinned by a test in its own package.

The architect-tree snapshot changed in 36 lines: `Progress: 0%` left every builder tooltip, and the MANY fixture's `bugfix-12` (now `estimate: 40`) shows `desc=40%` and `Estimate: 40%`. A script checked that every changed line is one of those two.

Cockpit harness: the fleet seeds #101 at 40 and #103 at 100 with phase 1's `writeEstimate`. Scenario 17 now checks the cell's drawn and spoken text and that no bar is drawn; the theme scenario's track-contrast check is gone. I syntax-checked it with `node --check` but did not run it: it needs its own Tower and VS Code.

Browser tests (`spec-2458-estimate-workspace-rows`, `spec-2458-estimate-tower-rows`) are in `PEERS_SUITE`. The Tower page loads under the peers config with the Machine Manager off, so neither moved to the machine-manager config. I ran them locally on a throwaway Tower (port 14158) at a 1-minute load of 19: 8 passed, phone (390×844) first, then desktop (1600×900). At both widths a row with a figure is exactly as tall as the same row without one, and on the Tower page the figure sits on the phase's line.

Seen in the phone screenshots and not caused by this change: on the workspace page at 390px the builder table is already wider than the screen, and the Open column is clipped. Removing the bar narrows the Progress column, which helps the title a little.

## Phase 4 (estimate_in_header)

A builder's message to its architect now carries the builder's figure in the header, and nothing else about the frame changes:

```
old: ### [BUILDER builder-aspir-2458 MESSAGE → architect | 2026-12-18T15:55:45.052Z] ###
new: ### [BUILDER builder-aspir-2458 MESSAGE · 40% → architect | 2026-12-18T15:55:45.052Z] ###
```

- **Formatter.** `formatBuilderMessage` takes an optional `estimate` and adds ` · <n>%` after `MESSAGE` only for one of the eleven validated integers. `null`, `undefined`, 45, `NaN` and the string `'40'` all give today's header, byte for byte. The frame stays three lines; the header grows by at most 8 bytes.
- **Tower.** `builderEstimateFor(workspace, builderId)` in `overview.ts` uses the pages' own steps: `getBuilder` for the registered worktree, `loadStoredBuilderIdentities` for the stored identity, then `projectIdForWorktree`, `findProjectFolder` and `readEstimate`. It never throws, and any miss is `null`. In `formatMessageForTarget` only the builder → architect line asks for it. It is skipped for raw sends, architect senders, non-agent senders (cron, Attention changes, the two UIs) and a sender of unknown workspace. Cross-workspace frames, the Machine Manager's frames and builder → builder frames take other branches and are unchanged.
- **One architect test.** `isArchitectSenderId` is now exported from `message-format.ts`. `senderHeaderLabel` and Tower's skip both use it, so they agree on who is not a builder.
- **Web parser.** `senderName` strips `(?: · \d{1,3}%)?` only right after `INSTRUCTION`/`MESSAGE`. So `REMOTE, your Tower · …` and other labels with ` · ` stay whole. `header` keeps the figure verbatim, and nothing renders `header`.

Every reader of the header line in the repository (from a grep of `apps/`, `packages/` and `scripts/` for the frame shape, `INSTRUCTION|MESSAGE` and the delivery-check functions):
- `apps/web/src/conversation/model/messages.ts` (`FRAME_HEADER`, `senderName`): **changed**, as above. `FRAME_HEADER` itself needed no change, because the figure sits inside the sender part.
- `packages/codev/src/agent-farm/servers/mailbox-delivery.ts`: `echoNeedle` and `submitEvidence` (first line, letters and digits only) and `framesLeftOnLine` (the stored head, its first 1024 characters, against the line). **Unchanged**: the needle is still the whole first line, unique by its timestamp, and the stored head is the text that was written, figure included. Tests now pin both on a header with the figure.
- `owner-time.ts`, `session-submit.ts` and `reset/self.ts` mention frames only in comments or by sender id. They do not parse the header.
- Docs: `codev/resources/arch.md` (Sender attribution) has a new paragraph on the figure. The other docs that print an example header print the cross-workspace architect frame, which does not change.

Tests: the formatter (exact headers for 0/40/100, today's header for null/undefined/45/NaN/'40'/110/-10, three lines, +8 bytes, raw). The route, through `POST /api/send` with a real temp worktree: the figure is carried, from a zero-padded folder too, and a lower figure replaces a higher one. Today's header when there is no figure, no project, or a hand-written file holding non-JSON, 45, `"40] ###"`, a newline with a forged frame, or no `setAt`, and when there is no status.yaml. With a figure on disk, these are unchanged: raw, `architect:review`, `architect`, `af-cron`, an unknown sender workspace, builder → builder and builder → another workspace. Also the echo needle, the after-Enter evidence, a stranded frame with the figure, and the web parser's `from` for old and new headers.

## Phase 5 (estimate_instructions)

What tells a builder to set its figure, in both trees:

- **Every phase task.** `codev*/protocols/progress-estimate.md` (byte-identical) is a short "## Your estimate" section: run `porch progress <id> <percent>` when you start this phase and before every message to your architect; your own judgment of the whole project, in steps of ten; it may go down; it commits nothing and nothing blocks on it. Porch resolves it through the four tiers (so an adopter's `.codev/` copy wins), puts in the project id, and ends every phase prompt with it. `buildPhasePrompt` is now a wrapper over the old body (`composePhasePrompt`), so all three paths get it once: a prompt file, the fallback prompt, and a phase the protocol does not define. No tier has the file → nothing is appended.
- **Beyond the plan: the verify task.** It is built by `verifyTaskDescription`, not `buildPhasePrompt`, so it would have missed the section. It now ends with it too, since the spec says every phase task. The other once-phase tasks carry it from `buildPhasePrompt`, followed by their checks and the "porch done" line.
- **The builder role**, both trees: one sentence before the table in "Telling the architect things".
- **The spawn prompts**, all nine protocols with one, in both trees (18 files). The Notifications paragraph was identical in all 18, so each gets the same line after `merged, blocked.`: "Before each, set your estimate: `porch progress {{project_id}} <percent>`." It is its own line, so the edit is a pure addition: the Spec 1280 deletion guard (spir, aspir, air, pir) failed on my first version, which appended it to the existing line, and needs no re-baseline now. Spawn fills `project_id` on all four paths. `release` has no spawn prompt (only `codev/protocols/release/protocol.md`, run by the architect), so nothing to change there.
- **The porch skill**, four copies: `porch progress [id] <percent>` in the command list and a short "## Your estimate" section.
- **Beyond the plan: the afx skill**, four copies. Its `afx status` paragraph lists the builder row's columns, so it now names **Estimate** too.
- **Command docs**, both trees: `overview.md` (the porch list); `agent-farm.md` (the `afx status` Estimate column, the example output re-aligned to the real widths, `estimate` and `estimateSetAt` in `--json`, and in `afx machine agents` "progress" becomes the builder's own estimate, with the computed `progress` noted as JSON-only for older Towers).

Tests: `spec-2458-estimate-fragment.test.ts` (the three paths, once and last; id substituted; `.codev/` override wins; nothing when no tier has it) and `spec-2458-estimate-text.test.ts` (fragments identical across trees; role line before the table; all nine spawn prompts in both trees, plus a check that no protocol with a spawn prompt is missed; all four porch skills). The verify-task test in `spec-1229-verify-ask.test.ts` now checks the task ends with the section.

## Review phase (2026-12-18)

Context refreshed at enter:review; state file read, `porch next` gave the review build task.

- Reviewed the whole diff against the spec. Every success criterion is met except the
  dashboard-e2e dispatch, which is done once on the gate head. The only person-facing reader of
  the computed `progress` left is the Stream Deck, as stated in the spec.
- Fixed in place: `estimateCell` in `status.ts` sat between `gateCell` and its doc comment.
- Routed: arch.md (Porch, State) gains a paragraph on porch's never-committed `local/` state.
  lessons-learned.md gains two cold lessons: the verify task is built outside
  `buildPhasePrompt`, and the Spec 1280 guard passes only pure additions.
- Review written at codev/reviews/2458-builders-say-how-far-along-the.md. The PR body lists the
  header readers, what gets worse, and the unrun cockpit harness.
- origin/main had not moved since the Phase 5 merge, so no new merge or hash regeneration.

### PR review round 1 (2026-12-18)

PR #2468 opened. Codex REQUEST_CHANGES (one point: no dashboard-e2e run named), Claude APPROVE
with nits. Fixed in place (7a9485b78):
- `MachineBuilderRow.estimate` is now optional, as the page's validator and reader already took
  it (a departure from the spec's literal type, noted in the review);
- `porch progress` checks the figure before it finds the project (new test), and the dead
  `/^-\d/` disjunct is gone;
- the double "and" in the afx skill (four copies), with the hashes regenerated.
The "Progress" column heading on the workspace page is kept per the spec, to raise at the gate.

Since the code is final unless round 2 finds more, I dispatched dashboard-e2e once, on
766c32511 (porch's iteration record on top of 7a9485b78):
https://github.com/cluesmith/codev/actions/runs/50365691159. I am waiting for it before
signalling round 2, so the reviewers see a finished run.

dashboard-e2e run 50365691159 (on 766c32511) finished as a failure, in one step only: "Run the
Tower page's notification tests". `spec-2296-notifications.test.ts:571` and `:934` failed
because the Machine Manager was not told of a stuck terminal or an answered request. This is
#2473, on main since #2454 (`attention/wake.ts`, the Machine Manager's waking rules). The same
two tests fail on aspir-2462 and air-2460 runs, and runs on bases before #2454 pass. The step
holding my two estimate suites passed. Named in the PR body, the review and the rebuttal. I did
not dispatch again.

### PR review round 2 (2026-12-18)

Codex REQUEST_CHANGES on one point, and it was right by the plan's own criterion: ordinary
once-phase tasks carried the estimate section before their checks and `porch done` line.
`handleOncePhase` now builds from `composePhasePrompt` and ends the whole task with the section.
A new test drives `next()` on a once phase with a check; it fails against the old order. Claude
APPROVE. Build passes, and the porch folder's 965 tests pass.

The dashboard-e2e run (on 766c32511) predates this fix. The code between them differs only in
porch's task text (`next.ts`, `prompts.ts`, a porch test), which no dashboard test exercises, so
I did not dispatch again (the order was once). The gate message says so.

### PR review round 3, and the gate pictures (2026-12-18)

Codex APPROVE and Claude APPROVE. Claude's one non-blocking note (a read-only global-DB open per
builder → architect message, in `builderEstimateFor`) is recorded and left alone: it is the
same reader the overview uses on every build. Both lanes warned that the tree changed. The
paths were main's pictures, which I copied in while they ran.

Gate pictures are in codev/reviews/2458-builders-say-how-far-along-the/, phone first:
- main: from the installed build (stamp: origin/main 52a4f50b7, nothing uncommitted), served by
  a scratch Playwright config (kept in my scratchpad) that keeps the Peers suite's isolation and
  starts the installed tower-server on throwaway port 14259;
- this build: the two estimate suites under playwright.peers.config.ts on throwaway port
  14261, 8 passed.

Correction to my phase 3 note: at 390px narrowing the Progress column does not give the title
any room. The title is cut to its first letter on main and on this build. On main the bar runs
off the edge; on this build the figure is in view and the Open button is clipped.

### At the gate: CI (2026-12-18)

Porch requested the `pr` gate at b31562b81. Before messaging, I read CI on the branch and found
the Tests workflow had failed on every head, in two ways the porch checks never run:
- the VS Code Work panel test (`apps/vscode/.../WorkApp.test.tsx`) pinned the removed bar by its
  inline width. It now checks the builder's figure, with no bar and no inline style in the cell;
- `skill-refresh.test.ts` failed on the PR's merge with main: main's #2464 changed the afx skill
  after my last merge. I merged origin/main again (clean) and regenerated the hashes (two new
  entries), as the standing order says.
Lesson routed to lessons-learned.md (Testing). The gate message waits for green CI on the new
head.

## Linux resume: merge origin/main

Resolved the Tower routes conflict by retaining both the builder-estimate and quota-watch formatter imports; the send paths remain separate. Confirmed the merged afx skill copies match their skeleton twins and regenerated shipped skill hashes. The PR gate is still pending.

## Integration review follow-up

Renamed the workspace table heading to Estimate and pinned it in the browser test. The keep-list test now checks the actual estimate writer path. On the preceding installed Porch, `porch progress 2458 90` prints command help and exits 1; the optional estimate command does not block the protocol or change phase state.

## Pre-merge verify (2026-12-19)

Built approval head d54e9abe2 with `pnpm --filter @cluesmith/codev-artifact-canvas build` and `pnpm --filter @cluesmith/codev build`. In packages/codev, ran `TOWER_TEST_PORT=14263 pnpm exec playwright test --config playwright.peers.config.ts spec-2458-estimate-workspace-rows spec-2458-estimate-tower-rows` against the fresh isolated Tower serving that build. All eight passed: phone and desktop showed the accessible plain-text estimate, no bar or text when unset, and no taller rows. Workspace showed the Estimate heading; Tower kept the estimate on the phase line. The live Tower was not used. No human verify was requested. This is the final thread entry before the Porch merge task.

## Final base integration

Merge b971e3d52 resolved only the two agent-farm command docs, keeping Estimate in the agents row and main’s new follow-ups in the attention row. Regenerated shipped hashes.
