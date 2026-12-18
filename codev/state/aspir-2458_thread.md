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
