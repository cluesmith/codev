# Plan: Agents read: optional live terminal id and harness per agent; an action and content slot per row in MachineTreeSection

**Specification**: [codev/specs/2492-agents-read-optional-live-term.md](../specs/2492-agents-read-optional-live-term.md)

## Executive Summary

The spec's recommended approaches: optional fields on the existing agents read (Read, Approach 1), and an
action descriptor plus a content slot rendered inside the agent row's own cell (Tree, Approach A), with a
`LiveSession` sibling extracted from `StuckSession`. The issue's added scope (three builder timing facts)
rides the same read and its peer projection.

Four phases, each one commit (or two where a baseline must land first), in dependency order: the server's
live terminal fields; the builder timing facts (estimate record, porch's `phase_since`, both reads); the
tree's slot, the model rows and `LiveSession`; the browser test and docs. Phases 1 and 2 touch only the
server, the types and the page's validator; phase 3 only `apps/web`; phase 4 only tests and docs.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "read_live_terminal", "title": "Agents read: terminalId and harness, per path"},
    {"id": "builder_timing", "title": "Builder timing facts: estimateAt, estimateChangedAt, phaseSince"},
    {"id": "tree_slot", "title": "MachineTreeSection action and content slot; LiveSession"},
    {"id": "browser_and_docs", "title": "Browser test at phone and wide widths; docs"}
  ]
}
```

## Phase Breakdown

### Phase 1: Agents read: terminalId and harness, per path

**Dependencies**: None

#### Objective

Each architect and builder row of `GET /api/machine/agents` carries `terminalId` and `harness` by the
spec's rule; stripped per request through a tunnel with no connected registration; never on the peer read.

#### Files to Create / Modify

- `packages/types/src/machine-reads.ts` — `terminalId?: string`, `harness?: string` on `MachineArchitectRow` and `MachineBuilderRow`, with doc comments naming the rule and the per-path table.
- `packages/codev/src/agent-farm/servers/live-agents.ts` — `LiveAgentFacts` gains `builderTerminals: Map<roleId, { terminalId, session }>` (the loop already has both); `LiveArchitectTerminal` already carries `terminalId` and `session`, and `liveArchitects` results are extended (or a parallel lookup) so the architect row can read them. Existing callers (overview, dashboard state) ignore the new member.
- `packages/codev/src/agent-farm/servers/machine-agents.ts` — `MachineAgentsSources.harnessOf(session, agent): string | null` (Tower's implementation: `resolveProfileForSession(session, sessionAgentOf(agent))?.app ?? null`, as `stuckRecord` does); `architectRow`/`builderRow` add `terminalId` only when `session.writable`, and `harness` only beside it and non-null. A pure `withoutLiveTerminals(report)` returns a copy without both fields on every row.
- `packages/codev/src/agent-farm/servers/tower-routes.ts` — `handleMachineAgents`: when `isOverTunnel(req)` and `connectedCloudServerUrl()` is null, answer `withoutLiveTerminals(report)`. A comment says why this uses `isOverTunnel` while the IDE check keeps `=== '1'`.
- `apps/web/src/machine/reportShapes.ts` — `terminalId: optional(isString)`, `harness: optional(isString)` on both row checks.
- Tests: `packages/codev/src/agent-farm/__tests__/machine-agents.test.ts`, `tower-routes.test.ts`, `peer-reads.test.ts`; `apps/web/__tests__/machine/reportShapes.test.ts`.

#### Deliverables

- [ ] Types and doc comments.
- [ ] Live facts expose builder and architect terminal ids and sessions.
- [ ] Rows carry the fields by the rule; strip function; route wiring with the tunnel condition.
- [ ] Validator accepts absent/string, refuses others.
- [ ] Tests for each scenario below.

#### Acceptance Criteria

- [ ] Spec test scenarios 1–8 pass.
- [ ] `stuckRecord` unchanged; its tests pass.
- [ ] `npm run build` and `npm test` (unit) pass.

#### Test Plan

- `machine-agents.test.ts`: fake sessions (writable / read-only / none) and a fake `harnessOf` (a name / null): a live writable architect and builder carry both; read-only carries neither; unidentified harness carries `terminalId` only; exited builder neither; the builder's `terminalId` equals its terminals-entry id.
- `withoutLiveTerminals`: removes both from every row, returns a new object, leaves the input untouched (shared build intact: spec scenario 6).
- `tower-routes.test.ts`: the agents route with the tunnel marker and a mocked `connectedCloudServerUrl` returning a server → fields present; returning null → absent; no marker → present.
- `peer-reads.test.ts`: projecting a local read whose rows carry the fields → no `terminalId`/`harness` in the peer answer, and the rules check passes.
- `reportShapes.test.ts`: absent ✓, string ✓, `null`/number/object ✗ for each field on each row kind.

### Phase 2: Builder timing facts: estimateAt, estimateChangedAt, phaseSince

**Dependencies**: Phase 1 (same files; avoids conflicting edits)

#### Objective

Each builder row of the machine and peer agents reads carries `estimateAt`, `estimateChangedAt` and
`phaseSince`, from the estimate record and porch's newly recorded `phase_since`.

#### Files to Create / Modify

- `packages/codev/src/lib/builder-estimate.ts` — `EstimateRecord.estimateChangedAt: string`; `writeEstimate` reads the previous record and keeps or moves it per the spec; `readEstimate` defaults an absent one to `setAt` and refuses a present non-instant one.
- `packages/codev/src/commands/porch/types.ts` — `ProjectState.phase_since?: string` with its doc comment.
- `packages/codev/src/commands/porch/state.ts` — `writeState` reads the replaced file's `phase` and `current_plan_phase` (absent file → changed) and sets or keeps `phase_since`. One place; every writer goes through it (`writeStateAndCommit` calls it). A file that cannot be parsed counts as changed.
- `packages/codev/src/agent-farm/servers/overview.ts` — `parseStatusYaml` reads `phase_since` (as it reads `started_at`); the overview builder gains `estimateAt`, `estimateChangedAt`, `phaseSince` (`string | null`) from the estimate record already read there and the parsed state.
- `packages/types/src/api.ts` — the three on `OverviewBuilder`, optional.
- `packages/types/src/machine-reads.ts` — the three on `MachineBuilderRow`, optional `string | null`.
- `packages/codev/src/agent-farm/servers/machine-agents.ts` — `builderRow` copies them.
- `packages/types/src/peer-reads.ts` — the three on `PeerAgentsBuilder` (optional, nullable) and in `PEER_READ_RULES` (`instant`, nullable, optional), with the doc comment's "not read" list unchanged.
- `packages/codev/src/agent-farm/peer/reads.ts` — the projection copies them.
- `apps/web/src/machine/reportShapes.ts` — `optional(nullOr(isTime))` for each.
- Tests: `packages/codev/src/__tests__/spec-2458-builder-estimate.test.ts` (extend), `packages/codev/src/commands/porch/__tests__/` (a new `state-phase-since.test.ts`), `overview.test.ts`, `machine-agents.test.ts`, `peer-reads.test.ts`, `reportShapes.test.ts`.

#### Deliverables

- [ ] Estimate record with `estimateChangedAt`, backward-compatible read.
- [ ] Porch records `phase_since`.
- [ ] Overview, machine and peer reads carry the three.
- [ ] Validator and peer rules accept them; tests.

#### Acceptance Criteria

- [ ] Spec test scenarios 18–20 pass; existing Spec 2458 tests pass unchanged (or are extended, not weakened).
- [ ] Build and unit tests pass.

#### Test Plan

- Estimate: write 40 at t1 → changedAt t1; 40 at t2 → setAt t2, changedAt t1; 50 at t3 → both t3; old-format file reads changedAt = setAt; bad changedAt → `null`.
- Porch: first write sets `phase_since`; a write with the same phase/plan phase keeps it; a plan-phase change moves it; a protocol-phase change moves it; a pre-existing file without it and unchanged phase stays without it (null on read).
- Overview/machine: a fixture builder with a record and a `phase_since` → the row carries all three; without → nulls.
- Peer: projection carries the three; rules accept absent/null/instant, refuse a number and a non-instant string.

### Phase 3: MachineTreeSection action and content slot; LiveSession

**Dependencies**: Phase 1 (row types)

#### Objective

Hosts can put a named button on each agent row and render content under it; Codev's own rendering is
unchanged; `LiveSession` renders a session from an identity.

#### Files to Create / Modify

- First commit of the phase: `apps/web/__tests__/machine/MachineTreeView.baseline.test.tsx` plus its committed markup file (`__tests__/machine/__baselines__/machine-tree.html`) captured from the **current** component for a fixture tree (running workspaces with architects, builders, a finished fold opened, a stopped group, the Machine Manager row; filter empty), React Aria ids normalized. This pins "before".
- `apps/web/src/machine/machineTree.ts` — `row` on `MachineBuilderNode` and `MachineArchitectNode` (`null` where no live architect).
- `apps/web/src/machine/MachineTreeView.tsx` — exported `MachineAgentWorkspaceRef`, `MachineAgentRowRef`, `MachineAgentAction`; props `agentAction`, `agentContent` threaded through `RowContext`; in `ArchitectItem` and `BuilderItem`, inside the `TreeItemContent` render function: call the hooks, render the action `Button` before `OpenIcons`, and after the row's line an `AgentSlot` wrapper (`useId()` id; `onKeyDown`, `onKeyUp`, `onPointerDown`, `onMouseDown`, `onClick` stop propagation; full width) when content is non-null. Nothing extra is rendered when both are null. Empty label → no button, one `console.error`.
- `apps/web/src/machine/machine.css` — the action button's and the slot's layout (full row width below the line; no horizontal overflow at 390 px).
- `apps/web/src/machine/StuckSession.tsx` — extract `LiveSession` (+ `LiveSessionIdentity`, `LiveSessionProps`); `StuckSession` wraps it.
- Tests: `apps/web/__tests__/machine/MachineTreeView.test.tsx` (extend), `machineTree.test.ts` (rows), `StuckSession.test.tsx` (unchanged; plus a `LiveSession` case), the baseline test.

#### Deliverables

- [ ] Baseline committed before the component changes, and still passing after them (props absent, and null-returning hooks).
- [ ] Model rows; hooks; action; slot; key and pointer isolation; ARIA rules.
- [ ] `LiveSession` exported; `StuckSession` unchanged in behaviour.
- [ ] Component tests.

#### Acceptance Criteria

- [ ] Spec test scenarios 9–15 and 17 pass.
- [ ] `MachineViewBoundaries.test.tsx`, `MachineView.test.tsx`, `StuckOpen.test.tsx`, `StuckSession*.test.tsx` pass.
- [ ] `apps/web` check-types, build and tests pass.

#### Test Plan

- Hooks: spies record calls per render; builders under a closed fold are absent, present after opening it; workspace/stopped/manager/fold rows never; each call's kind, key (`machineRowKey`), workspace path/name and row.
- Action: `getByRole('button', { name })`; `aria-expanded` only when given; `aria-controls` equals the slot's id only when expanded and content rendered; press calls `onPress`; `isDisabled`; empty label renders none and logs.
- Keys: an `<input>` in the content; fire ArrowDown/Up/Left/Right, Home, End, Enter, Space, Escape, `a` with user-event → `document.activeElement` stays the input, `expandedKeys` unchanged (an architect row stays open/closed), no typeahead jump.
- Pointer: click inside the content → focus not moved to the row.
- Live update: rerender with a fresh tree of the same keys → a mount-counting child mounted once.
- Filter hides the row → content unmounted; cleared → mounted again.
- `LiveSession`: with the pane loader mocked, renders `AgentPane` with the identity's terminal id, tab id (terminal id when null) and harness.

### Phase 4: Browser test at phone and wide widths; docs

**Dependencies**: Phase 3

#### Objective

Show the slot in a real browser, keyboard only, at 390 px and 1280 px, with and without it, and composed
with `LiveSession`; record the new contract in the docs.

#### Files to Create / Modify

- `apps/web/playwright/fixture/machine-tree.html` and `machine-tree.tsx` — a fixture page mounting `MachineTreeSection` with a fixture tree; query parameters choose: no hooks; hooks with a toggle action and a focusable content (an input and a button); hooks with `LiveSession` over the existing fake PTY socket (`fake-pty-socket.ts`).
- `apps/web/playwright/machine-tree-slot.spec.ts` — the scenarios below, in both viewport sizes.
- `apps/web/playwright/global-setup.ts` — preload the new fixture page, as the others are.
- `codev/resources/arch.md` — the agents read's new fields and their per-path rule; the tree's host hooks; `LiveSession`; `phase_since` in porch state. Mirror in `codev-skeleton/` only if a skeleton file describes these (checked by grep).

#### Deliverables

- [ ] Fixture page and Playwright spec.
- [ ] Docs.

#### Acceptance Criteria

- [ ] `pnpm --filter @cluesmith/codev-web test:browser -- machine-tree-slot` passes in Chromium.
- [ ] Full build and unit tests pass.

#### Test Plan

- Without hooks: Tab from before the tree lands on the first row; arrows move rows; no action button exists.
- With hooks, closed: Tab through a builder row: row → name link → action → dashboard link → IDE button → next row; Enter on the action opens the content (host state in the fixture).
- Open: Tab from the action → dashboard → IDE → the content's input; ArrowDown/Home/End/letters typed in the input stay in it (its value changes, tree focus does not); Shift+Tab walks back the same way.
- At 390 px: `document.documentElement.scrollWidth <= innerWidth`; the slot is within the tree's width.
- Composed: `LiveSession` in the slot renders the fake terminal, takes a height > 0 inside the cell, and keys typed reach the fake socket, not the tree.

## Review notes folded in (plan iteration 1)

- **Agent identity for the harness.** `sessionAgentOf` (private in `stuck.ts`) is exported and `harnessOf` uses exactly the identity `stuckRecord` uses: a builder's **registered** key from the terminals entry (not the lowercased role id), an architect's name, in the workspace's scope. So the two reads cannot disagree.
- **Architect sessions.** `ArchitectState` already carries `terminalId`; the architect row's session is looked up with `sources.sessions().getSession(terminalId)`, so only `builderTerminals` is added to `LiveAgentFacts`. The row's `harness` is resolved from the session, not `ArchitectState.harness` (the launch record's); the doc comment says so.
- **Mocks.** Every `vi.mock('.../tower-tunnel.js')` factory that the route module loads under (notably `tower-routes.test.ts`) gains `connectedCloudServerUrl`; the existing tunnel-marked agents test keeps passing.
- **Marker value.** A route test sends the marker with a value other than `1` and no registration: the fields are stripped (`isOverTunnel`).
- **Doc comment.** `machine-agents.ts`'s "spawns no process and makes no network call" stays true; it gains that the build resolves each live agent's profile from config already loaded (or reads it, if `resolveProfileForSession` does).
- **`repair.ts`** writes `status.yaml` directly (two places); a repaired record keeps what it had and gains `phase_since` at porch's next write. Stated in the review; not changed.
- **Collapse too.** Phase 3's tests close and reopen the architect row as well as filtering: content unmounts and returns.
- **Focus isolation.** Phase 3 also checks focus events from inside the content (no row re-focus), and `LiveSession`'s extraction is its own commit.
- **Composed browser case** keeps the real `AgentPane` over the fake PTY socket; only unrelated boundaries are stubbed. If that proves impossible, it is reported as blocked, not weakened.
- **Final verification** runs `apps/web`'s check-types, build and tests as well as the root build and tests (the root `npm test` covers `@cluesmith/codev` only).

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| React Aria handles events at the row in capture phase or via native listeners, so React `stopPropagation` at the slot is not enough | Medium | Keys leak to the tree | Phase 3's tests fail first; then check RAC's `useGridListItem`/`useSelectableItem` handlers and, if needed, add native listeners on the wrapper in the capture phase |
| Baseline markup includes unstable ids | Medium | Flaky baseline | Normalize `id`, `aria-labelledby`, `aria-controls`, `aria-describedby` values generated by React Aria/`useId` |
| `writeState` reading the old file changes porch's I/O behaviour in tests that mock fs | Low | Porch test breaks | Read guarded by try/catch → "changed"; run the porch test suite in phase 2 |
| The peer rules' size bounds change with three more fields per builder | Low | A page over the bound | Check `PEER_READ_*` size bounds and their tests; the fields are fixed-length instants |
| Fake PTY socket in the fixture does not fit `LiveSession`'s socket path | Medium | Composed case cannot run | Reuse `terminal-in-agent-pane.spec.ts`'s approach; if `AgentPane` needs more stubbing, stub the loader to a minimal pane and say so in the review |

## Documentation Updates

`codev/resources/arch.md` (agents read fields and per-path rule, tree host hooks, `LiveSession`, porch
`phase_since`). No README change. Lessons go in the review.
