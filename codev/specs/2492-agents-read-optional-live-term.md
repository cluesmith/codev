# Specification: Agents read: optional live terminal id and harness per agent; an action and content slot per row in MachineTreeSection

## Problem Statement

A host page that embeds Codev's Machine views (Codev Cloud's Work view) wants to show an agent's live
session inline, under that agent's row in the Workspaces tree, when a person opens it. Two shared pieces
stop it today:

1. **The agents read** (`GET /api/machine/agents`, `MachineAgentsReport`) says which architects and
   builders exist and what state they are in, but not which live terminal each one has, nor the harness it
   runs on. A host cannot open a session it cannot name. The only read that names terminals today is the
   decisions read's Stuck items (`StuckTerminal.terminalId`, `.harness`), and only for stuck agents.
2. **The Workspaces tree** (`MachineTreeSection`, `apps/web/src/machine/MachineTreeView.tsx`) has no place
   for a host to put a button on an agent row, nor anywhere under the row to render what that button opens.
   And the session component that renders a live terminal for a person (`StuckSession`,
   `apps/web/src/machine/StuckSession.tsx`) accepts only a stuck terminal's record, which an ordinary row
   does not have.

The issue text places `MachineTreeSection` in the shared `workspace-views` package; its comments correct
that: it and `StuckSession` live in `apps/web/src/machine/`, and the host copies app modules from there.
This spec follows the comments.

A later comment adds three optional timing facts per builder (`estimateAt`, `estimateChangedAt`,
`phaseSince`) to the machine and peer agents reads, for a page that shows how long since a builder last
made progress. They ride the same read and are specified in section 1b.

## Current State

- `MachineArchitectRow` carries `name`, `tabId`, `agentState`, `lastDataAt`. `MachineBuilderRow` carries
  the builder's facts (id, role id, tab id, phase, gate, PR, served state, …). Neither names a terminal or
  a harness. Built in `packages/codev/src/agent-farm/servers/machine-agents.ts` from the rehydrated
  terminals entry and `applyLiveAgentFacts`; one build is shared across callers, and the IDE availability
  is added per request.
- The route serves both a local caller (with the Tower key) and Codev Cloud's proxy (through the tunnel,
  stamped `x-codev-tunnel-proxy`). The decisions read through the same routes already carries live terminal
  ids for stuck agents, and marks every workspace `terminalOverTunnel: true` (#2403), because this Tower's
  upgrade handler admits a keyless terminal socket from the tunnel when the tunnel is connected to a
  registered Codev Cloud server and the socket's `Origin` is that server's.
- The peer `agents` read (Spec 2125, `packages/types/src/peer-reads.ts`) is an allowlist projection of the
  local read: `tabId` and `lastDataAt` are already "not read". Peer grants carry only read capabilities
  (`read`, `read-decisions`) and messaging; none opens a terminal on the receiving Tower.
- `MachineTreeSection` renders a React Aria `Tree` (a `treegrid`, `keyboardNavigationBehavior="tab"`):
  workspace → architect → builder rows, builders that have finished folded under a "N finished builders"
  row. Hosts already pass optional props (`onStartWorkspace`, `onStopWorkspace`, `onAddWorkspace`,
  `workspaceBase`, `ideFor`, `machineManager`; Issues #2344, #2376), each absent meaning "as on Codev's own
  page". The tree's model nodes (`MachineArchitectNode`, `MachineBuilderNode`, `machineTree.ts`) do not
  keep the read's row they were built from.
- `StuckSession` takes `opened: OpenedSession` (a `StuckTerminal` inside it) and renders `AgentPane` with
  the terminal id, the tab id (falling back to the stuck item's id), the harness, the workspace's base and
  the host's setting store.

## Desired State

### 1. The agents read

`MachineArchitectRow` and `MachineBuilderRow` (`packages/types/src/machine-reads.ts`) each gain two
**optional** fields:

| Field | Type | Present when | Absent when |
|---|---|---|---|
| `terminalId` | `string` | the agent's terminal has a live PTY session that is writable, and the read path allows it (below) | no session, an exited or read-only session, an older Tower, or a read path that does not allow it |
| `harness` | `string` | `terminalId` is present and Tower identifies the harness in that session (`claude`, `codex`, `gemini`, `opencode`, …) | as above, or the harness is not identified |

- `terminalId` follows the Stuck items' rule (`stuckRecord`: only while `session.writable`), so the two
  reads never disagree on an agent's terminal id. `harness` is computed as there (the session's resolved
  profile's `app`) but is **deliberately narrower**: `stuckRecord` gives a harness for any session, even a
  read-only one; this read gives it only beside a `terminalId`, since the harness serves only to open the
  terminal. `stuckRecord` is not changed. Absent, never `null`: an older Tower and "none" read the same.
- The build needs facts it does not reach today: `applyLiveAgentFacts` keeps each builder's role id → tab
  id but drops its terminal id, and the agents read's sources have no profile resolver. Both are extended
  (a role id → terminal id map on the live facts; a harness resolver on `MachineAgentsSources`, injectable
  so tests can drive the read-only and unidentified cases).
- Never terminal contents, screen text, transcripts or anything read from the PTY: an identifier and a
  harness name only.
- An architect row exists only for a live architect, so it nearly always carries `terminalId`. A builder
  that has exited (most finished builders) has none: a host has nothing to open there.

**Per read path:**

| Path | `terminalId` / `harness` | Why that is no new capability |
|---|---|---|
| Local `GET /api/machine/agents` with the Tower key | Present, by the rule above | The key admits every terminal socket on this Tower (`decideWebSocketAuthorization`, step 2). |
| The same route through Codev Cloud's proxy (the tunnel marker present) | Present only while the tunnel is connected to a registration with a server address (`connectedCloudServerUrl()` non-null); otherwise stripped from every row, per request | That is the precondition this Tower's upgrade handler checks before it admits a keyless terminal socket from the tunnel (#2403); the socket itself still needs the stamped key and that server's `Origin` at the handshake. Without a connected registration no tunnel socket is admitted, so the read names nothing that could be opened. |
| The peer `agents` read (one Tower reading another, Spec 2125) | **Never.** The allowlist does not gain them | No grant capability opens a terminal on the receiving Tower, so the existing grant does not cover it. |

The fields are computed in the shared build (as every other row fact is); the tunnel stripping is applied
per request into a copy, as the IDE availability already is per request. A request is "through the tunnel"
by `isOverTunnel` (any value of the marker: for withholding, the wider test is the safe one); the handler's
existing IDE check keeps its own `=== '1'`, and a code comment says why the two differ.

The strip is a consistency guard, not the main safeguard: a request carrying the marker came through a
connected tunnel client, so `connectedCloudServerUrl()` is null then only in a teardown race (or for a local
caller forging the header, who holds the key and could open any terminal anyway). It keeps the read's
promise exactly aligned with the socket's rule at small cost, and is implemented as one small function.

The page's report validator (`apps/web/src/machine/reportShapes.ts`) accepts each field as absent or a
string, and rejects any other value (the read then fails as any malformed read does). Older pages already
tolerate unknown fields (the validator checks listed fields only), so an older page reading a newer Tower
is unaffected.

### 1b. Three builder timing facts (added to the issue's scope in its fourth comment)

`MachineBuilderRow` gains three **optional** fields, each `string | null` (an ISO 8601 UTC instant), absent
from a Tower older than this build exactly as `estimate` is. A page elsewhere computes "time since last
progress" from them at each read.

| Field | Meaning | Null when |
|---|---|---|
| `estimateAt` | when the builder last set its estimate: the estimate record's existing `setAt` | it has set none (no valid record) |
| `estimateChangedAt` | when the estimate's **value** last changed; setting the same figure again does not move it | it has set none |
| `phaseSince` | when the builder's current phase (the row's `phase`: the active plan phase where porch has one, else the protocol phase) began | porch has not recorded it (state written by an older porch, a soft-mode builder, no porch state) |

- **The estimate record** (`packages/codev/src/lib/builder-estimate.ts`, `local/estimate.json`) gains
  `estimateChangedAt`. `writeEstimate` reads the previous record first: a different figure (or none) sets
  `estimateChangedAt = setAt = now`; the same figure sets `setAt = now` and keeps the previous
  `estimateChangedAt` (or the previous `setAt` when the previous record has none). `readEstimate` returns
  `estimateChangedAt` too: a record without it (written before this change) reads as
  `estimateChangedAt = setAt`; a record whose `estimateChangedAt` is present but not a UTC instant is not a
  whole record and reads as `null`, as any other malformed record does. The file stays gitignored; nothing
  is committed.
- **`phaseSince`** comes from porch's state. Porch records `phase_since` (an ISO instant) in `status.yaml`:
  whenever porch writes the state, if the pair (`phase`, `current_plan_phase`) differs from the pair in the
  file it replaces (or there is no file), `phase_since` is set to the write's time; otherwise the value in
  the state is kept. Porch's state writer does this in one place, so every transition (advance, plan-phase
  advance, rollback, init) is covered without each call site remembering. A state file without it reads as
  `null`; no guess from `started_at` or `updated_at`. Builder discovery reads it into the overview builder
  (`phaseSince`) as it reads the phase.
- **The peer agents read** gains the same three on `PeerAgentsBuilder`: each optional and nullable, checked
  as instants by `PEER_READ_RULES` (so a read of an older Tower still checks), filled from the local row by
  the projection. They are timestamps of a builder's own progress, of the same nature as `blockedSince`
  which the peer read already carries; they carry no text, no path and nothing from a terminal.
- **The page's validator** accepts each as absent, `null` or a time; anything else fails the read.
- They are given on every read path (local, the proxy, the peer read): unlike `terminalId` they open nothing.

The tree's model keeps the row it was built from: `MachineBuilderNode.row: MachineBuilderRow`, and
`MachineArchitectNode.row: MachineArchitectRow | null` (null for the "no architect" row, a recorded owner
that is not running, and an architect that has yet to start).

### 2. MachineTreeSection: an action and a content slot per agent row

Two new optional props on `MachineTreeSectionProps`, exported with their types from
`apps/web/src/machine/MachineTreeView.tsx`:

```ts
/** The workspace an agent row belongs to. */
export interface MachineAgentWorkspaceRef { path: string; name: string }

/** An agent row, as both hooks receive it: its kind, its stable key, its workspace, and its data. */
export type MachineAgentRowRef =
  | { kind: 'architect'; key: string; workspace: MachineAgentWorkspaceRef; node: MachineArchitectNode; row: MachineArchitectRow | null }
  | { kind: 'builder';   key: string; workspace: MachineAgentWorkspaceRef; node: MachineBuilderNode;   row: MachineBuilderRow };

/** The button a host puts on an agent row. */
export interface MachineAgentAction {
  /** Its accessible name ("Open the session of builder-aspir-42"). Required and non-empty. */
  label: string;
  /** What it shows; the label when absent. */
  content?: ReactNode;
  onPress: () => void;
  /** Given: it reports whether the row's content is open (`aria-expanded`), and names it (`aria-controls`) while open. */
  expanded?: boolean;
  isDisabled?: boolean;
}

agentAction?: (agent: MachineAgentRowRef) => MachineAgentAction | null;
agentContent?: (agent: MachineAgentRowRef) => ReactNode | null;
```

- **Which rows.** Both hooks are called for every architect row and every builder row the tree renders,
  including builders under the "finished builders" fold. "Renders" means *drawn*: its ancestors are open
  and the filter does not hide it. Both hooks are therefore called from inside the row's `TreeItemContent`
  render function, not from the item's body (React Aria's collection pass builds items under a closed row
  too). Never for workspace, Machine Manager, stopped or fold rows. Hooks are called on every render, so a
  host keeps them cheap and pure. `key` is the tree's row key (`machineRowKey`), stable across reads and distinct across
  workspaces; `workspace` lets a host tell apart identical terminal ids in different workspaces.
- **The action** is a React Aria `Button` the section renders from the descriptor, its accessible name the
  `label` (`aria-label`). It sits in the row's controls, before the dashboard and IDE icons. A `label` that
  is empty after trimming is a host bug: the section renders no action for that row and logs one
  `console.error` naming the row's key, rather than an unnamed button.
- **The content** is rendered under the row (after the row's line, inside the same tree item, full width)
  whenever `agentContent` returns non-null for it: the host says when it is open. Content without an action
  is allowed (a host may open it from elsewhere).
- **ARIA consistency.** The wrapper's id comes from `useId()` (the row key, JSON with quotes and spaces,
  cannot be an id). `aria-expanded` is rendered only when `expanded` is given, as given. `aria-controls` is
  rendered only when `expanded` is true **and** content is rendered for the row, so it never names a missing
  element. Whether `expanded` matches the content is the host's to keep; the section does not derive it.
- **Nothing opens by itself.** The section holds no open state for these hooks and calls neither on its
  own initiative; what is open is whatever the host returns.
- **Keyboard.** Arrow keys, Home/End, Enter/Space, Escape and typing (typeahead) inside the content do not
  reach the tree: the tree neither moves its focus, nor opens or closes a row, nor jumps by typeahead. Tab
  and Shift+Tab move in the document's order, which for a builder row is: the row, its name link, the
  action, the dashboard link, the IDE button, then the content's focusable elements, then the next row
  (an architect row has its chevron before its name link). No trap and no reordering by the section.
  Pointer presses inside the content do not move the focus to the row or toggle it.
- **The way back is the host's.** The section stops keys at the content's edge, Escape included (a live
  terminal needs it). Content that consumes Tab itself, as a terminal does, must give the person its own
  way out (a Close, as the Attention card has); the section cannot, and does not try.
  The tree keeps valid `treegrid` semantics: no new `row` or `gridcell`, and the content lives inside the
  agent row's own cell.
- **Across reads** the row's tree item keeps its key, so open content is not remounted by a live update (a
  terminal stays connected). A row the filter hides, or whose parent is closed, is not rendered, and its
  content unmounts with it; the host's open state is untouched, and the content returns when the row does.
- **Absent, nothing changes.** With neither prop, or with hooks that return null for a row, that row (and
  the section) renders byte-identical to today and behaves as today. Codev's own page (`MachineView.tsx`)
  passes neither.

### 3. The session component for an ordinary row

`apps/web/src/machine/StuckSession.tsx` exports a sibling, `LiveSession`, that renders the same session
(`AgentPane` through the workspace's routes, its height, its loading and failure lines, its focus rule)
from a live session's identity alone:

```ts
export interface LiveSessionIdentity {
  terminalId: string;
  /** Its tab on the workspace's page (draft and typing history key); null: the terminal id is used. */
  tabId: string | null;
  harness: string | null;
  /** The display name, the section's accessible name. */
  name: string;
}
export interface LiveSessionProps {
  session: LiveSessionIdentity;
  id: string; base: string; settingStore: ConversationSettingStore; active: boolean; onGone: () => void;
}
```

`StuckSession` becomes a thin wrapper that maps its `OpenedSession` onto `LiveSession` (keeping its tab-id
fallback to the stuck item's id). The Attention page's use, props and rendering do not change.

### Where the host takes these from

`MachineTreeSection` and its new types from `apps/web/src/machine/MachineTreeView.tsx`; `LiveSession` from
`apps/web/src/machine/StuckSession.tsx`; the row types from `@cluesmith/codev-types`. The host updates its
copy from the merge commit; that copy and the Work view's own UI are the host's work, not this project's.

## Success Criteria

- [ ] `MachineArchitectRow` and `MachineBuilderRow` declare `terminalId?: string` and `harness?: string`.
- [ ] Local agents read: a live writable agent carries `terminalId` (equal to the Stuck item's for the same agent) and `harness` when identified; an exited, read-only or session-less agent carries neither.
- [ ] Through the tunnel with a connected registration: the fields are present (positive test); through the tunnel with none: absent from every row (negative test).
- [ ] Peer `agents` read: neither field, whatever the local read holds (test).
- [ ] The page validator accepts the fields absent or as strings, and rejects other values; reports from an older Tower (fields absent) still validate.
- [ ] The tree's model nodes carry their read row; architect rows without a live architect carry `row: null`.
- [ ] Component tests: the action renders with its accessible name and `aria-expanded`/`aria-controls`; pressing it calls `onPress`; the content renders under the row when returned and not otherwise; both hooks receive kind, key, workspace and row for every architect and builder row, including under the finished fold; neither is called for other rows.
- [ ] Component tests: arrow keys, Home/End, Enter/Space, Escape and typed letters inside the content do not move the tree's focus, open or close rows, or typeahead; a live update with the same rows does not remount the content.
- [ ] Byte-identical (the issue's acceptance wording): the section's markup with the props absent, and with hooks returning null for every row, equals the markup of the section before this change for the same fixture tree. React Aria's generated ids are normalized out of both before comparing; everything else is compared exactly.
- [ ] `MachineBuilderRow` and `PeerAgentsBuilder` declare `estimateAt`, `estimateChangedAt`, `phaseSince` as optional `string | null`; the machine read fills them from the estimate record and porch state; the peer read carries them and its rules check them as optional nullable instants.
- [ ] `writeEstimate`: a new figure moves `estimateChangedAt`, the same figure does not; `readEstimate` reads an old record's `estimateChangedAt` as its `setAt` and refuses a malformed one.
- [ ] Porch writes `phase_since` when the phase or plan phase changes and keeps it otherwise; a state file without it gives `phaseSince: null`.
- [ ] A browser test (Playwright, Chromium) of the tree with and without the slot, at phone width (390 px) and wide (1280 px), driven by keyboard only: the tab order written above; arrows, Home/End and typing in the content do not move the tree; no horizontal overflow at phone width. One case puts `LiveSession` (over the fixture's fake terminal socket) in the slot, so the two deliverables are shown composed, with the session sized inside the tree's cell.
- [ ] `StuckSession`'s existing tests pass unchanged; `LiveSession` renders a session from an identity without a `StuckTerminal`.
- [ ] `MachineViewBoundaries.test.tsx` and the rest of `apps/web` and `packages/codev` tests pass; the build passes.

## Constraints

- No new capability: `terminalId` and `harness` appear only where the caller can already open that terminal on that Tower (table above); the peer read's allowlist never gains them. It gains only the three timing instants (section 1b).
- Optional fields only: older Towers, older pages and the sdk's readers stay valid. The one stored format that changes (the estimate record, porch's `status.yaml`) gains an optional field that older readers ignore and newer readers default.
- Server/client isolation (#1189) holds: the types live in `codev-types`; no new import between `codev-core`/`codev` and `codev-sdk`.
- `MachineTreeSection`'s default rendering and behaviour (no new props) do not change; Codev's own page passes neither prop.
- No new route, no new grant capability, no change to the terminal socket's admission rules.
- The issue carries no Baked Decisions section.

## Assumptions

- Every HTTP route on Tower outside its public allowlist, `/api/machine/agents` included, is behind the Tower key (the tunnel stamps it on what it proxies): verified at the single HTTP choke point in `tower-routes.ts` (`isRequestAllowed`).
- #2403's socket admission (tunnel marker + stamped key + registered server's `Origin`) is in every Tower that will send these fields, since it predates them; so "the field is present" implies "the socket would be admitted" for a page on that server's origin.
- The host (Codev Cloud) opens terminals over the tunnel only, as it already does for Stuck items, and decides what its action and content are.

## Solution Approaches

### Read: Approach 1 — optional fields on the existing agents read (recommended)
Add the two fields to each row, computed in the shared build, stripped per request where the path does not allow them.
- Pros: one read the host already polls; no new route; same rule as the Stuck items.
- Cons: the shared build carries the fields for every caller, so the per-request strip must not be forgotten on the tunnel path (tested both ways).

### Read: Approach 2 — a per-agent lookup route (`GET …/agents/<key>/terminal`)
- Pros: the id is fetched only when a person opens a row.
- Cons: a new authenticated surface, a round trip before every open, and a race between the tree's read and the lookup. Rejected.

### Read: Approach 3 — the host joins the decisions read's Stuck items
- Cons: only stuck agents have one. Does not solve the problem. Rejected.

### Tree: Approach A — action descriptor and a render slot inside the row's cell (recommended)
- Pros: the section owns the button, so the accessible name and `aria-expanded` are guaranteed; the content stays inside the agent row's cell, so treegrid semantics hold; absent props render nothing extra.
- Cons: the section has to isolate the content's key and pointer events from the tree's handlers.

### Tree: Approach B — the host passes any ReactNode as the action
- Cons: nothing guarantees an accessible name or the expanded state. Rejected.

### Tree: Approach C — the content as a child tree item
- Cons: it would become a row the arrow keys land on, and change the tree's levels and counts. Rejected.

## Open Questions

- **Critical:** none.
- **Important:** none open. The tunnel rule (connected registration) is stricter than the decisions read's `terminalOverTunnel` (always true); that is deliberate, as the issue asks for the fields only where the terminal can already be opened, and the decisions read is left as it is.
- **Nice-to-know:** whether Codev's own page should one day use the slot itself (not in this project).

## Test Scenarios

1. **Read, local:** a workspace with a live architect and two builders (one live, one exited) → architect and live builder carry `terminalId` and `harness`; exited builder carries neither; ids match the terminals entry.
2. **Read, read-only session:** a session that is not writable → no `terminalId`.
3. **Read, unidentified harness:** writable session with no resolved profile → `terminalId` present, `harness` absent.
4. **Read, tunnel connected:** marker present, `connectedCloudServerUrl()` returns a server → fields present.
5. **Read, tunnel not connected:** marker present, it returns null → fields absent from every row; the rest of the report equal.
6. **Read, shared build:** a local request after a tunnel request without a registration still sees the fields (stripping does not mutate the shared build).
7. **Peer read:** projection of a local read with the fields → no `terminalId`/`harness` in any row.
8. **Validator:** absent ✓, string ✓, `null`/number/object ✗.
9. **Tree hooks:** called once per architect and builder row per render with the right kind/key/workspace/row; finished builders included once the fold is open; never for workspace/manager/stopped/fold rows.
10. **Action:** accessible name, press, `aria-expanded` true/false, `aria-controls` names the content's id while open; disabled.
11. **Content keys:** inside an input in the content, ArrowDown/Up/Left/Right, Home, End, Enter, Space, Escape, a letter → tree focus and expansion unchanged; the input receives the keys.
12. **Content pointer:** clicking inside the content does not move focus to the row.
13. **Live update:** rerender with a new tree object with the same keys → the content's component is not remounted.
14. **Filter/collapse:** filtering out the row unmounts the content; clearing the filter renders it again.
15. **Byte-identical default:** baseline markup captured from the current component (committed before the change) equals markup with props absent and with null-returning hooks.
16. **Browser:** 390 px and 1280 px, keyboard only, with and without the slot (see Success Criteria).
18. **Estimate record:** write 40 → changedAt=t1; write 40 at t2 → setAt=t2, changedAt=t1; write 50 at t3 → both t3; an old record `{estimate, setAt}` reads changedAt=setAt; a bad changedAt → null.
19. **Porch phase_since:** init writes it; a write with the same phase keeps it; a plan-phase advance moves it; a state file without it and an unchanged phase stays without it.
20. **Timing on reads:** the machine read's builder row carries the three from fixtures; the peer projection carries them; the peer rules accept absent/null/instant and refuse other values.
17. **LiveSession:** renders the loading line and then `AgentPane` with the identity's terminal id, tab id (or the terminal id when null) and harness; `StuckSession` tests unchanged.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| React Aria's tree handles keys or presses from inside the content (typeahead, arrows, row focus) | Medium | Focus jumps out of a live terminal | Stop key and pointer propagation at the content's wrapper; component and browser tests for each key |
| The tunnel strip mutates the shared build | Low | Local readers lose the fields | Strip into a copy; test 6 |
| Default markup drifts (an extra wrapper) | Medium | Breaks "byte-identical" | Render nothing extra when both hooks give null; baseline test committed first |
| A host's hooks are slow or impure | Low | Slow tree renders | Documented as called on every render; must be cheap and pure |
| An agent's terminal is replaced between reads | Medium | Open content shows a dead session | The new `terminalId` reaches the host's hooks on the next read; `LiveSession` keeps `onGone`; replacing the content is the host's choice |

## References

- Issue #2492 and its three comments (the contract).
- Spec 2045 (Machine view, agents read), Spec 2125 (peer reads), Spec 2294 / Issue #2401 (StuckSession), Issue #2403 (terminal sockets through the tunnel), Issues #2344 and #2376 (host props on `MachineTreeSection`), Issue #2449 (role ids, Stuck items).
- `packages/codev/src/agent-farm/servers/stuck.ts` (`stuckRecord`), `machine-agents.ts`, `tower-routes.ts` (`handleMachineAgents`), `utils/server-utils.ts` (`decideWebSocketAuthorization`, `isOverTunnel`), `tower-tunnel.ts` (`connectedCloudServerUrl`).
