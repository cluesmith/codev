# Review: Agents read: optional live terminal id and harness per agent; an action and content slot per row in MachineTreeSection

## Summary

The machine agents read now names each live, writable agent's terminal and harness (local reads, and the Cloud proxy only while the tunnel has a connected registration; never the peer read), and carries three builder timing facts (`estimateAt`, `estimateChangedAt`, `phaseSince`) on every path. `MachineTreeSection` takes an optional action and content slot per agent row, and `LiveSession` renders a session from an identity alone. Four plan phases; with neither hook the section renders byte-identical to before.

## Spec Compliance

- [x] `MachineArchitectRow` / `MachineBuilderRow` declare `terminalId?: string`, `harness?: string` (Phase 1)
- [x] Local read: writable live agent carries `terminalId` (same as the Stuck item's) and `harness` when identified; exited, read-only or session-less agent carries neither (Phase 1)
- [x] Tunnel with a connected registration: fields present; with none: stripped from every row, into a copy (shared build untouched); a marker value other than `1` also strips (Phase 1)
- [x] Peer `agents` read: neither field. The shared fixture plants sentinel values, and the existing "no sentinel in any answer" test proves the allowlist leaves them out (Phase 1)
- [x] Page validator: absent or string accepted, other values rejected; older reports validate (Phase 1)
- [x] Model nodes carry their row; architect rows without a live architect carry `row: null` (Phase 3)
- [x] Component tests: action name, `aria-expanded` / `aria-controls`, press, content shown only when returned, hooks receive kind/key/workspace/row for every drawn architect and builder row including under the finished fold, never for other rows (Phase 3)
- [x] Component tests: arrows, Home/End, Enter/Space, Escape, typed letters and focus inside the content do not move the tree; a live update with the same rows does not remount content; filter and collapse unmount and restore it (Phase 3)
- [x] Byte-identical: committed baseline (`__baselines__/machine-tree.html`, captured before the change, generated ids renumbered) equals the markup with hooks absent and with hooks returning null (Phase 3)
- [x] Timing fields on `MachineBuilderRow` and `PeerAgentsBuilder`, filled from the estimate record and porch state, checked by the peer rules as optional nullable instants (Phase 2)
- [x] `writeEstimate` moves `estimateChangedAt` only on a new figure; `readEstimate` defaults an old record's to `setAt` and refuses a malformed one (Phase 2)
- [x] Porch's `writeState` sets `phase_since` when (`phase`, `current_plan_phase`) changes and keeps it otherwise; a file without it gives `phaseSince: null` (Phase 2)
- [x] Browser test (Chromium) at 390 px and 1280 px, keyboard only, with and without the slot, tab order, no horizontal overflow, and a composed case with the real `LiveSession` + `AgentPane` over the fake PTY socket (Phase 4; 8 cases pass; full apps/web browser suite 212 passed, 12 skipped)
- [x] `StuckSession` tests unchanged and passing; `LiveSession.test.tsx` renders a session from an identity (Phase 3)
- [x] `MachineViewBoundaries.test.tsx`, apps/web (check-types, build, unit tests) and packages/codev tests and build pass (every phase; porch build + tests checks)

## Deviations from Plan

- **Phase 1 (read_live_terminal):** the architect asked for #2485's tests to be fixed in this PR (they failed porch's tests check here and on main): commit 459603ae5 makes the IDE PATH tests independent of where Node lives and has the stream window test judge the allowance by Tower's own readings. Fixes #2485.
- **Phase 2 (builder_timing):** two pre-existing flaky tests failed porch's tests check. On the architect's word, their fixes were cherry-picked from builder 2496 (test files only): 945038907 ← 7c55e686c (spec-2296 comparer: each same-size write gets its own mtime) and b799ac80d ← b7c4bbb03 (session-manager spawn test runs a long-lived command). `porch repair` (`repair.ts`) still writes `status.yaml` directly and was not changed: a repaired record gains `phase_since` at porch's next phase change.
- **Phase 3 (tree_slot):** split into three commits as reviewers suggested (baseline, slot, `LiveSession` extraction). The baseline file is written with `UPDATE_BASELINE=1` rather than `toMatchFileSnapshot`, which refused in this setup. The slot also stops focus events: without that, focusing inside content when the tree had no focused row made the collection move focus to the first row.
- **Phase 4 (browser_and_docs):** the browser test found two faults in Phase 3's slot that jsdom could not show, fixed in 6b5d5115c: (1) the slot stopped Tab, so Tab from the content's last stop went to the next row's name link; the slot now lets Tab through and it leaves the tree; (2) a press on the content's blank area focused the row (the browser's nearest focusable ancestor); the slot is now `tabIndex={-1}`. Removing either fix fails exactly its own case at both widths.
- **Spec wording:** the spec says Tab from the content goes on to "the next row". In a treegrid only one row is a tab stop, so Tab leaves the tree, as it already did from any row's controls; the arrows reach the next row. The test asserts what the browser does.
- React Aria's row already stops non-Tab keys from its children; the slot's key stoppers are a second guard (with every stopper removed, only the press case fails).

## Consultation Feedback

In the spec and plan rounds Gemini produced no output (the `agy` lane skips when unauthenticated), so only Codex and Claude reviewed; the PR round ran Codex and Gemini. ASPIR runs no per-phase implementation review.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: parity with `stuckRecord` overstated (it gives a harness for read-only sessions) → **Addressed**: `terminalId` follows `stuckRecord` exactly; `harness` is stated as a deliberate narrowing; `stuckRecord` unchanged.
- **Concern**: contradictory `expanded` / content states; a `string` label cannot guarantee non-empty → **Addressed**: `aria-controls` only when `expanded` is true and content is rendered; `aria-expanded` only when given; an empty label renders no action and logs one `console.error`.
- **Concern**: cut the byte-identical requirement → **Rebutted**: it is the issue's acceptance wording; narrowed to normalize React Aria's generated ids.

#### Claude (COMMENT)
- **Concern**: tab order stated two ways → **Addressed**: written out once; the browser test asserts it.
- **Concern**: wrapper id source → **Addressed**: `useId()`.
- **Concern**: "rows the tree renders" must mean drawn rows → **Addressed**: hooks called inside `TreeItemContent`'s render.
- **Concern**: no way back from content (Escape stopped, terminal consumes Tab) → **Addressed**: stated as the host's (its own Close).
- **Concern**: builder terminal ids and harness resolver not plumbed → **Addressed**: stated in Desired State.
- **Concern**: tunnel strip near-unreachable → **Addressed**: kept, described as a consistency guard.
- **Concern**: `LiveSession` never composed in the slot → **Addressed**: the browser test's composed case.
- **Concern**: two tunnel predicates → **Addressed**: a code comment says why they differ.

### Plan Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: `sessionAgentOf` private → **Addressed**: exported; `harnessOf` uses the same identity as `stuckRecord`.
- **Concern**: collapse unmount/remount not covered → **Addressed**: Phase 3 tests close and reopen the architect row.
- **Concern**: don't stub `AgentPane` in the composed browser case → **Addressed**: real `AgentPane` over the fake PTY socket.
- **Concern**: marker value other than `1` → **Addressed**: route test added.
- **Concern**: final verification must cover apps/web → **Addressed**: apps/web check-types, build and tests run each phase.

#### Claude (APPROVE)
- **Concern**: nine partial `tower-tunnel.js` mock factories → **Addressed**: extended with `connectedCloudServerUrl`.
- **Concern**: architect row's `harness` must come from the session, not `ArchitectState.harness` → **Addressed**, and the doc comment distinguishes them.
- **Concern**: `repair.ts` writes `status.yaml` directly → **Addressed** by stating it (above); not changed.
- **Concern**: consider `onFocus` in event isolation; split `LiveSession` into its own commit → **Addressed** (both).
- **Concern**: `machine-agents.ts` doc comment about no process / no network call → **Addressed**: still true, comment updated.

### PR Phase (Round 1)

#### Codex (APPROVE)
- No concerns raised.

#### Gemini (APPROVE)
- **Concern** (non-blocking): a landing after Add or Stop (`focusIfFree`) treats focus on a button inside a host's slot as free and could move it to the landed row → **Addressed**: `focusIsFree` now treats any focus inside `.codev-machine-agent-slot` as not free; a new test keeps the focus on a button in the content through such a landing, and fails without the fix.

## Lessons Learned

### What Went Well
- Committing the markup baseline before touching the component made "byte-identical" a test, not a claim.
- Planting sentinel `terminalId` / `harness` in the shared peer fixture turned an existing negative test into proof that the allowlist leaves them out, with no new peer code.
- Writing `phase_since` in porch's single state writer covered every transition without touching call sites.

### Challenges Encountered
- Pre-existing failing and flaky tests (#2485's IDE PATH and stream window tests, the spec-2296 comparer, the session-manager spawn test) blocked porch's tests check in phases 1 and 2; each was characterized alone, reported, and fixed on the architect's word.
- React Aria's event handling inside a treegrid row: jsdom passed while the browser showed two faults (Tab and blank-area press). The Phase 4 browser test caught both.

### What Would Be Done Differently
- Write the browser test alongside the slot in Phase 3 rather than after it: the jsdom tests could not see focus movement on Tab or the browser's focus-on-press rule.

### Methodology Improvements
- Porch's `tests` check runs only `@cluesmith/codev`; a change under `apps/web` needs its own check-types, build and tests run by hand each phase. A per-package check would catch drift earlier.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` (ours only; the skeleton carries no arch.md) — the `/api/machine/agents` row gains `terminalId` / `harness` with the per-path rule (local; proxy only with a connected registration; never peer) and the three timing facts; porch's `status.yaml` gains `phase_since`; `MachineTreeSection`'s `agentAction` / `agentContent` hooks, `LiveSession`, and the slot's key/press rules. Also one clause in `resources/commands/agent-farm.md`, in both `codev/` and `codev-skeleton/`.
- No hot-tier change: these are subsystem details of the Machine read and view, not cross-cutting rules every builder needs up front.

## Lessons Learned Updates

- Routed: cold — Testing — [From 2492] A slot inside a React Aria treegrid row must be checked in a real browser for Tab and for presses on its blank area; jsdom showed neither fault.
  - Applies when: host content is rendered inside a React Aria collection item; does not apply when: content renders outside the collection.
  - Came from: something that went wrong (Phase 3), caught by Phase 4's Playwright test.
- No hot-tier change: narrow to React Aria collections.

## Flaky Tests

- `bugfix-2313-config-watcher.test.ts` (packages/codev): failed once in Phase 1's porch tests check, passed on rerun. Left running.
- `spec-2296-comparer` half-written case (packages/codev): same-size writes shared an mtime, so the parse cache missed the change (2 of 3 alone). Fixed by the cherry-pick 945038907 ← 7c55e686c from builder 2496.
- `session-manager.test.ts` "spawns a shellper and returns connected client" (packages/codev): `/bin/echo` exited before the size assertion (2 of 5 alone). Fixed by the cherry-pick b799ac80d ← b7c4bbb03 from builder 2496.
- `stream.test.ts` window case (packages/codev): on Linux the window always drains, so the "allowance kept" branch runs only where the OS leaves data queued; fixed for #2485 in 459603ae5 by judging the allowance by Tower's own readings.
- Failing session-manager runs leave orphan test shellpers (`session-mgr-test-*`); swept from this worktree after each run.

## Follow-up Items

- The host (Codev Cloud's Work view) updates its copy of `MachineTreeView.tsx` / `StuckSession.tsx` from the merge commit and builds its own action and content; that is the host's work.
- Whether Codev's own Machine page should use the slot itself (spec's nice-to-know).
- `porch repair` could set `phase_since` itself instead of waiting for porch's next phase change.
