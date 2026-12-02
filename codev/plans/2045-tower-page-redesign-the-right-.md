# Plan: The Tower page's right panel as a Site view

**Specification**: [codev/specs/2045-tower-page-redesign-the-right-.md](../specs/2045-tower-page-redesign-the-right-.md)

## Executive Summary

The spec's Approach 2. `GET /api/site` stays the machine report and gains only the R12 fields. Two light
machine-scope reads sit beside it: `GET /api/site/agents` (the tree, built from the overview's own
discovery and serving functions, never waiting on the forge) and `GET /api/site/decisions` (every running
workspace's `## Open` section, cached per file by modification time, size and inode). The Site tab is a
React component in the existing pane bundle, mounted by `tower.html` in place of Home's markup. It uses
React Aria Components' `Tree` (a `treegrid`, `keyboardNavigationBehavior="tab"`: arrows move between rows
and expand or collapse, Tab enters a row's links and buttons), Lucide icons, the SDK's state helpers, and
the Decisions tab's own card, form and draft handling, exported from `packages/workspace-views`.

The work runs from contracts and helpers, through the two server reads, to the shared Decisions pieces,
then the Site view's pure logic, its UI, the page integration, and last the end-to-end suite and docs.
Each phase is a commit on `builder/aspir-2045`. One PR, opened in the Review phase.

**Measured before planning** (2 Dec, esbuild, minified, React external):

| Piece | Gzip |
|---|---|
| Pane bundle today (`site-manager-pane.js`) | 191,826 B (711,783 B raw; CSS 7,605 B) |
| React Aria `Tree` + `TreeItem` + `TreeItemContent` | ≈ 47.9 KB |
| Four Lucide icons | ≈ 2.0 KB |
| `renderMarkdown` (markdown-it + DOMPurify), needed by the shared Decisions card | ≈ 63.4 KB |

So the bundle is expected to grow by roughly 115–130 KB gzip (about 192 KB to about 320 KB). This was
reported to the architect with the plan, as the spec asks. The markdown share is the cost of using the
Decisions tab's own component. The PR states the measured sizes before and after.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Site contracts and SDK state helpers"},
    {"id": "phase_2", "title": "The decisions read, its parse cache, and the report's decisions fields"},
    {"id": "phase_3", "title": "The agents read and the report's owner field"},
    {"id": "phase_4", "title": "Shared Decisions pieces and the item deep link"},
    {"id": "phase_5", "title": "The Site view's model and reads"},
    {"id": "phase_6", "title": "The Site view in the pane bundle"},
    {"id": "phase_7", "title": "The Tower page shows Site; Home's controls removed"},
    {"id": "phase_8", "title": "End-to-end suite, screenshots and docs"}
  ]
}
```

## Phase Breakdown

### Phase 1: Site contracts and SDK state helpers

**Dependencies**: None

#### Objective

Fix the shapes every later phase shares, and put the state rules the page needs into the SDK, so the page,
the dashboard and the VS Code sidebar cannot disagree (spec Constraints: "a case the page needs … is added
to the helpers").

#### Files to Create / Modify

- `packages/types/src/site-status.ts`: `SiteWorkspace.decisionsFile`, `openDecisions`, `decisionsReason`;
  `SiteAgent.spawnedByArchitect` (R12).
- `packages/types/src/site-reads.ts` (new), exported from `packages/types/src/index.ts`:
  - `SiteAgentsReport`: `{ generatedAt, ide: { available, reason }, workspaces: SiteAgentsWorkspace[] }`.
  - `SiteAgentsWorkspace`: name, path, running, lastUsed, `error: string | null` (R13a's
    per-workspace reason), `architects: SiteArchitectRow[]`, `builders: SiteBuilderRow[]`.
  - `SiteArchitectRow`: name, tab id, `agentState`, `lastDataAt`.
  - `SiteBuilderRow`: id, tab id, issue id and title, protocol, phase, protocol phase, plan phases and
    progress, `blockedGate`, `blockedSince`, `spawnedByArchitect`, worktree path, `pr: { number, merged,
    draft: boolean | null } | null`, `agentState`, `lastDataAt`.
  - `SiteDecisionsReport`: `{ generatedAt, workspaces: SiteDecisionsWorkspace[] }`, each with the
    workspace's name and path, `file: { path, version } | null`, the parsed `DecisionsDocument`
    (every item under `## Open`, ruled ones included), and `reason: string | null`.
- `packages/types/src/api.ts`: `OverviewBuilder.pr?: { number: number; merged: boolean } | null`
  (additive; read from `status.yaml`'s last `pr_history` entry, Phase 3).
- `packages/sdk/src/builder-helpers.ts`:
  - `formatAgeWords(iso, now)`: "just now", "12 min", "2 h", "3 d", **beside** `formatAge`, which keeps
    its compact form and its tests.
  - `siteActivityState(agentState, lastDataAt, alive-less fallback, now)` returning
    `'working' | 'asking' | 'idle' | 'exited'` with the time to age it from. It applies the existing
    `classifyServedState` rule and covers two cases the helpers lack today:
    - **A builder at a gate.** Tower serves `blocked` ahead of everything else, but the raw facts still
      ride on the same row (`alive`, `activity`, `activityAt`, `needsInput`). The helper reads the state
      from them (R8: "a builder at a gate keeps its own activity state"). Its time is `activityAt`,
      else the gate's `since`.
    - **No served state**: the PTY-silence rule (`IDLE_WAITING_THRESHOLD_MS` against `lastDataAt`).
  - `isFinishedBuilder(phase, exited, merged)`: phase `verified` or `complete`, or exited with a merged
    PR (R7).
- Tests: `packages/sdk/src/__tests__/builder-helpers.test.ts` (or the file the existing helper tests
  live in), `packages/types` type-level checks where the package has them.

#### Deliverables

- [ ] Contracts above, documented in place.
- [ ] The three SDK helpers, with `formatAge` unchanged.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] `formatAge`'s existing assertions pass unchanged; `formatAgeWords` is covered at each boundary.
- [ ] `siteActivityState` is covered for: each served state; a stale `working`; `backgroundWork`; served
  `blocked` with each raw activity (`working`, `needs-input`, `idle`, none) and with `alive: false`;
  `dead`; no served state, silent and not silent.
- [ ] `pnpm --filter @cluesmith/codev-types check-types`, the SDK's build and tests pass; the SDK stays
  environment-agnostic (its boundary test passes).

#### Test Plan

Unit tests only (vitest), SDK package.

---

### Phase 2: The decisions read, its parse cache, and the report's decisions fields

**Dependencies**: Phase 1

#### Objective

Serve every running workspace's open decisions in one cheap machine-scope read, and give `/api/site` and
`afx site` the per-workspace decisions facts (R12, R13 decisions half, R13a's per-workspace reason).

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/decisions/parse-cache.ts` (new): `DecisionsParseCache`.
  - Resolves the configured path through the existing `configuredDecisionsPath` (in `decisions/file.ts`).
  - Keys each entry on `mtimeNs` (bigint `stat`), size and inode. On a hit it only stats the file: no
    read, no parse.
  - Re-parses on every read a file whose parse used a date-less stamp (the parser's "today" rule). The
    parse result already says which stamps had no date; if it does not, a small flag is added to the
    parser's stamp result rather than re-scanning the text.
  - Reports "no file" (`decisionsFile: false`), an unreadable file or invalid path (`null` and the
    reason), and the document with its problems.
  - Bounded: entries for workspaces no longer known are dropped on each read.
- `packages/codev/src/agent-farm/servers/site-decisions.ts` (new): `readSiteDecisions(sources)` builds a
  `SiteDecisionsReport` for running workspaces, one cache instance per Tower process.
- `packages/codev/src/agent-farm/servers/site-status.ts`: `readSiteStatus` fills `decisionsFile`,
  `openDecisions` (unruled items under `## Open`) and `decisionsReason` for **every known** workspace
  from the same cache. `SiteStatusSources` gains a `decisions` source, so tests inject it.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `'GET /api/site/decisions'` beside
  `'GET /api/site'`, machine scope, keyed like `/api/site`.
- `packages/codev/src/agent-farm/commands/site.ts`: `afx site` prints "N open decisions" per workspace
  where known; `--json` carries the fields as served.
- Tests (new): `__tests__/decisions-parse-cache.test.ts`, `__tests__/site-decisions.test.ts`; extend
  the existing site-status and `afx site` tests.

#### Deliverables

- [ ] Cache, read, route, R12 decisions fields, `afx site` output.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] An unchanged file costs one path resolution and one `stat`: the test spies on the file reader
  and the parser and sees neither called on a second read.
- [ ] A change of mtime, size or inode re-parses. A file with a date-less stamp re-parses every read,
  and its instants follow the injected clock across midnight.
- [ ] Covered cases: no file; unreadable file; invalid or escaping `dashboard.decisionsFile`;
  `open-missing`; `open-multiple`; `ruled-multiple`; an item with its own problem; ruled items
  (served, but not counted in `openDecisions`); a stopped workspace (counted in `/api/site`, absent
  from the decisions read).
- [ ] One workspace's failure leaves the others' answers intact and carries its own reason.
- [ ] Budget: with 50 known and 15 running temp workspaces, the warm read and the R12 work inside
  `/api/site` each take ≤ 250 ms (median of 5), well under the 2 s poll. Spawns no process; makes no
  network call.
- [ ] `afx site --json` carries the three fields; `GET /api/site/decisions` answers `SiteDecisionsReport`.

#### Test Plan

Unit tests on temp directories with an injected clock; a route test through the existing Tower route
test harness. No test Tower on port 4100, nothing under `~/.agent-farm`.

---

### Phase 3: The agents read and the report's owner field

**Dependencies**: Phase 1

#### Objective

One machine-scope read with exactly the facts the tree shows, from the same functions the workspace
overview uses, never waiting on the forge (R13 agents half, R12 `spawnedByArchitect`, R13a's
per-workspace reason).

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/overview.ts`:
  - `parseStatusYaml` keeps the last `pr_history` entry's `pr_number`, beside its `merged`;
    `discoverBuilders` sets `OverviewBuilder.pr`. This is additive: existing readers ignore it.
  - `OverviewCache.peekForgeFacts(workspaceRoot)`: issue titles and open-PR draft flags **from what the
    cache already holds** (both the four-section and the bundled caches), never dispatching a fetch.
    Its result says which facts were unknown.
- `packages/codev/src/agent-farm/servers/site-agents.ts` (new): `readSiteAgents(sources)`.
  - Every known workspace (`getKnownWorkspacePaths` and the instance list), with the NULL-workspace
    (Site Manager) rows filtered out.
  - For each running one, the same enrichment `handleOverview` does:
    - `getRehydratedTerminalsEntry`;
    - `loadStoredBuilderIdentities`, then `discoverBuilders` filtered to the live role ids;
    - `lastDataAt` from the PTY session;
    - `serveAgentState`;
    - `liveArchitects`.
  - Titles: `peekForgeFacts`, else `status.yaml`'s title.
  - Each workspace inside its own `try`, so one failure becomes that workspace's `error`.
  - `ideAvailability(viaTunnel)` for the report's `ide` field.
- The enrichment loop in `handleOverview` is extracted into a shared function in `tower-routes.ts` (or
  a small module beside it), so the overview and the agents read run the same code, not two copies.
- `packages/codev/src/agent-farm/servers/site-status.ts`: `agentsOf` fills `SiteAgent.spawnedByArchitect`
  from the builders table, already read for each workspace by `loadStoredBuilderIdentities`.
- `tower-routes.ts`: `'GET /api/site/agents'`.
- Tests (new): `__tests__/site-agents.test.ts`; extend the overview parser tests (`pr_number`), the
  site-status tests (`spawnedByArchitect`), and the `afx site --json` test.

#### Deliverables

- [ ] `pr` on overview builders, `peekForgeFacts`, the shared enrichment, the read, the route, the R12
  owner field.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Covered cases:
  - a workspace with no architect;
  - a builder with no recorded owner;
  - a builder whose owner is not running;
  - a stopped workspace (listed, not running, no agents);
  - a cold overview cache (titles from `status.yaml`, `draft: null`, no fetch: the test asserts the
    forge fetchers are never called);
  - a warm cache (titles and draft flags from it);
  - `pr_history` with several entries (the last one's number and merged);
  - one workspace whose `.builders/` cannot be read (its `error` set, the others intact).
- [ ] `handleOverview`'s output is unchanged apart from the additive `pr` field; its existing tests
  pass.
- [ ] Budget: 50 known and 15 running temp workspaces with builders; warm read ≤ 250 ms (median of 5).
- [ ] `afx site --json` carries `spawnedByArchitect` for builders and `null` for others.

#### Test Plan

Unit tests with temp workspaces, a temp `global.db` through the existing test helpers, injected terminal
entries and a spied `OverviewCache`; route test as Phase 2.

---

### Phase 4: Shared Decisions pieces and the item deep link

**Dependencies**: None (the code is independent of Phases 1–3; ordered here so Phase 6 can use it)

#### Objective

Let the Site list rule exactly as the Decisions tab does, with the tab's own code (R3), and make one
item addressable from a link (R10), without changing the tab's behaviour.

#### Files to Create / Modify

- `packages/workspace-views/src/components/DecisionsView.tsx` is split, moving code without changing it:
  - `components/decisions/DecisionCard.tsx`: card, `RulingForm`, `CurrentRuling`, `Stamp`, `QaThread`,
    options.
  - `components/decisions/DecisionsMarkdown.tsx`: markdown, link and image handling.
  - `components/decisions/HeldDrafts.tsx`: gains an optional per-draft scope label (the workspace),
    which the tab does not pass.
  - `components/decisions/rulingState.ts`: `RulingState`, `withDraft`, `draftTarget`, `reconcile`, and
    a `useRulingState(doc, fileMissing, host)` hook holding one draft store.
  - `components/decisions/HostContext.tsx`: the host provider.
  - `DecisionsView.tsx` composes these exactly as today.
- The card gains a stable anchor, `decisionCardDomId(itemId, scope?)`, used for R10's scroll target and
  for the Site list's rows (its scope keeps two workspaces' `main-1` apart).
- `packages/workspace-views/src/index.ts` exports `DecisionCard`, `HeldDrafts`, `DecisionsHostProvider`,
  `useRulingState`, `decisionCardDomId` and their types.
- `DecisionsView` takes an optional `focusItem` and a callback for when it is consumed. After the first
  document arrives, it scrolls that card into view and focuses it. An id not in that document is
  consumed silently; a failed first read keeps the target for the next.
- `apps/web/src/hooks/useTabs.ts`: `?tab=decisions&item=<id>` keeps the item target in state when it
  removes the params, and `App` hands it to `DecisionsView`.
- `apps/web/src/lib/decisionsHost.ts` and `lib/api.ts`: `createDecisionsHost(baseUrl, authHeaders)`,
  the same fetch, rule and image functions with a base. The dashboard's host becomes
  `createDecisionsHost(getApiBase(), …)`, with the same behaviour; the Site view uses one per workspace
  (`./workspace/<enc>/`).
- Tests: the existing `packages/workspace-views` tests and `apps/web/__tests__/DecisionsView.dashboard-host`,
  `App.decisions-tab`, `useTabs.decisions` and `fetchDecisions` tests pass **unchanged**. New tests
  cover the exported pieces (a card in another tree, two scopes with the same id), the anchor, the
  `item` deep link (present, absent, unknown, first read failing), and `createDecisionsHost` with a
  base.

#### Deliverables

- [ ] The split, the exports, the anchor, `focusItem`, the deep link, `createDecisionsHost`.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Every pre-existing Decisions test passes without edits.
- [ ] `?tab=decisions&item=main-3` opens the tab and focuses `main-3`'s card once loaded.
- [ ] `pnpm --filter @cluesmith/codev-workspace-views test` and `check-types`, and the apps/web unit
  tests touched, pass.

#### Test Plan

Unit and component tests (vitest, Testing Library, jsdom).

---

### Phase 5: The Site view's model and reads

**Dependencies**: Phases 1, 2, 3 (contracts and routes), 4 (`createDecisionsHost`)

#### Objective

All of the Site view's decisions as small pure functions, each tested without a browser. Ordering, row
content and icon targets stay easy to change when the owner sees the design (spec Risks; the architect's
note).

#### Files to Create / Modify (all new, under `apps/web/src/site/`)

- `siteTree.ts`: builds rows from a `SiteAgentsReport` plus the per-workspace open-decision counts.
  - Owner fallback: none → `main` → "no architect". An owner that is not running gets a Stopped row.
  - Finished builders fold, one fold per architect.
  - The stopped group, with its "N with open decisions" count.
  - The workspace summary ("3 architects · 4 builders").
  - Chips: "N decisions", "N asking", the gate ("at pr gate · 2 h"), the PR (number, merged, draft).
  - "idle 2 d".
- `siteOrder.ts`: R8a: workspaces, then architects, then builders. The activity time is *now* while
  any agent works, else the newest `since` (or `lastDataAt`).
- `siteExpansion.ts`: R8b defaults, and remembered expansion in `localStorage`
  (`codev-site-expansion`). Each value is validated; junk, unknown keys and non-booleans fall back to
  the default.
- `siteFilter.ts`: R8c: workspace name, architect name, builder id, issue title or number,
  case-insensitive. Matches keep their ancestors expanded and unfold finished matches; no match gives
  one line.
- `decisionsList.ts`: R2. Membership (unruled items of running workspaces) and identity (workspace, id).
  - Order: instant first; then workspace name; then file position, last first.
  - The recommendation, credited to the id's prefix.
  - File-level problem lines in the tab's words, and unreadable-file lines.
- `machineLine.ts`: R1's figures and thresholds, each threshold's words, "not known", "last reading"
  and "not checked".
- `targets.ts`: R9 and R10 target functions, one per row kind and surface.
  - Dashboard: `workspace/<enc>/?tab=…`; `?tab=decisions&item=<id>` for a Decisions row; no tab for a
    row with no live terminal.
  - IDE: the workspace path for workspace, architect and Decisions rows; the worktree for a builder
    row.
  - All relative, so they hold under `/t/<tower>/`.
  - Each target has its accessible name ("Open main's terminal in the dashboard").
- `siteReads.ts`: the two reads.
  - Coalesced and generation-guarded; never overlapping.
  - Agents: on each nudge (coalesced), with a 15 s backstop.
  - Decisions: every 2 s, only while the Site tab is shown and `document.visibilityState` is
    `visible`; at once after a ruling.
  - Failure states (R13a): the first read failing; a later read failing (the last good data kept, with
    its time and the reason); Tower unreachable, reported once.
  - Requests carry the pane's existing key headers (`getAuthHeaders` in the pane, not the page's).
- `ageClock.ts`: a 30 s tick for ages without a read (R8d).
- Tests (new, `apps/web/__tests__/site/*.test.ts`), one file per module above, covering every bullet of
  the spec's Verification list that is logic rather than layout: ordering, default expansion, filter,
  remembered expansion (malformed, unknown), owner fallback, state mapping, Decisions membership,
  order, tie-breakers, empty state, duplicate ids across workspaces, failure states, machine-line
  thresholds, and each icon target (local, under a prefix, and for rows with no live terminal).

#### Deliverables

- [ ] The modules above, with no React and no DOM except `siteReads.ts` (fetch and timers, injected for
  tests) and `siteExpansion.ts` (storage, injected).
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Every logic item of the spec's Verification list has a named test.
- [ ] apps/web `check-types` and the new tests pass.

#### Test Plan

Unit tests with fixed reports, an injected clock, injected fetch and storage, and fake timers.

---

### Phase 6: The Site view in the pane bundle

**Dependencies**: Phases 4 and 5

#### Objective

The Site tab's UI: the machine line, the Decisions list with in-place ruling, the tree, the filter and the
legend, in the dark Tower palette, accessible and correct at four widths. It is mountable from the page
through the pane bundle's one global.

#### Files to Create / Modify

- `apps/web/package.json` and `pnpm-lock.yaml`: `react-aria-components` 1.23.0 (Apache-2.0) and
  `lucide-react` 1.86.0 (ISC), pinned exactly. Lucide is imported icon by icon.
- `apps/web/src/site/SiteView.tsx`: the layout, top to bottom (spec Desired State), and the footer
  (R17).
- `apps/web/src/site/MachineLine.tsx`: R1, with "Machine details" calling the page's `selectTab('machine')`.
- `apps/web/src/site/DecisionsPanel.tsx`: R2–R4.
  - One `DecisionsHostProvider` and one `useRulingState` per workspace.
  - Rows expand in place to the shared `DecisionCard`; the first row is expanded when there is one item.
  - Held drafts at the top, labelled with their workspace, each with Discard.
  - "Decisions · N open"; "No decisions are open."; problem and unreadable lines.
- `apps/web/src/site/SiteTree.tsx`: R5–R8d on React Aria's `Tree` with
  `keyboardNavigationBehavior="tab"`.
  - Glyph shapes: ● working, ◆ asking, ○ idle, – stopped. Each has a text alternative.
  - The name link; the chips; the two icon buttons (`SquareTerminal`-style Dashboard icon, `Code`-style
    IDE icon; the final icon choice is judged by eye), named, with tooltips. The IDE icon is disabled
    with the reason when the IDE server is not available.
  - The finished-builders fold, and the stopped group with Start.
  - Live updates keep row keys stable, so expansion, focus and scroll hold.
- `apps/web/src/site/site.css`: everything scoped under `.codev-site`.
  - Palette from the mockup, with contrast checked (R20).
  - Wrapping at narrow widths, icons kept on the right (R21).
  - The workspace-views `--codev-wv-*` tokens mapped for the shared card, and only the Decisions rules
    of `workspace-views/styles.css` brought in. A test checks that no selector in the bundle's CSS
    matches a class `tower.html` uses outside the Site root.
- `apps/web/src/pane/paneApi.tsx` and `main.tsx`: the existing global `window.codevSiteManagerPane`
  gains `site: { mount(element, host), update(input), nudge(event) }`. It stays the bundle's **one**
  global: Spec 2041's pane test asserts that, and it stands.
  - `host` carries the page's own `openIde(folder)`, which keeps the key-gated cookie mint in one
    place, plus `startWorkspace(path)` and `selectTab(id)`.
  - `update` carries the latest `SiteStatus`, the cloud status, peer warnings and the IDE's
    availability.
- Tests (new, `apps/web/__tests__/site/SiteView.test.tsx` and siblings):
  - Keyboard: arrows, right and left, Home and End; Tab into a row's buttons.
  - Every icon named.
  - A ruling through the shared form posts to `workspace/<enc>/api/decisions/rule`.
  - Held drafts.
  - Failure lines.
  - R19a: an item carrying `<script>`, an `onerror` handler and a `javascript:` link renders inert in
    the Site list.
  - R20: every text colour the panel uses has a computed contrast of at least 4.5:1 against its
    background.
  - The pane API's `site` methods.

#### Deliverables

- [ ] The components, CSS and pane API extension; dependencies added.
- [ ] Bundle built: one script and one stylesheet; no `eval`, `new Function`, `data:` fonts or other
  host; sizes recorded against the baseline above.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The existing pane suite (`apps/web/__tests__/SiteManagerPane.test.tsx`) passes.
- [ ] The new component tests pass, including R19a and the contrast check.
- [ ] `vite build -c vite.pane.config.ts` succeeds, and the bundle check passes.
- [ ] If the measured growth is far above this plan's estimate, the architect is told with the numbers
  before going on.

#### Test Plan

Component tests (vitest, Testing Library, jsdom). The bundle check is the existing pane-bundle test;
layout is verified in Phase 8's Playwright run.

---

### Phase 7: The Tower page shows Site; Home's controls removed

**Dependencies**: Phase 6

#### Objective

The page itself. Rename Home to Site and mount the view. Remove what R15 removes. Move Peers to Machine.
Fix the toast per event. The Site Manager pane offers Start only when the Site Manager is not running.

#### Files to Create / Modify

- `packages/codev/templates/tower.html`:
  - The tab strip reads "Site". A remembered `home` reads as `site` (R18).
  - The Site tab's element is mounted through `codevSiteManagerPane.site`. Even with `?pane=tabs`,
    where the Site Manager's own pane is not attached, the Site view is mounted.
  - The page hands the view: `/api/site` on each reading (the Machine tab's existing reading, no
    second poll); the cloud status; the IDE's availability from `/api/status`; peer warnings from
    `refreshPeers`; and a nudge per event.
  - `overview-changed` no longer toasts or notifies. Its nudge refreshes the Site tab (R15). Other
    events toast as today.
  - Removed, with their CSS (R15):
    - Home's markup and `renderSiteSummary`;
    - `renderInstance` and `renderRecentItem`;
    - the Launch form and the `/api/browse` autocomplete;
    - `stopInstance` and `restartInstance`;
    - the copy-path button;
    - the New Shell row.
  - `launchPath` stays, as the view's `startWorkspace`. `openIde`, `ideTargetUrl` and
    `ideFolderUriPath` stay.
  - The Peers panel's markup and code move into the Machine tab, below what is there (R14).
  - Without the pane's script, the Site tab says the Site view could not be shown and points to the
    Machine tab and `afx site`; Machine works fully. This is the one change to Spec 2041's "the right
    pane works fully without the script", a direct result of R19.
- `apps/web/src/pane/SiteManagerPane.tsx` (and `siteManagerStore.ts` if it holds the actions):
  - Start only for `stopped`, `off` ("Start for this session") and `failed`, each with its reason.
  - No buttons for starting, running or not ready (R16).
- Tests:
  - `apps/web/__tests__/SiteManagerPane.test.tsx`: the controls table, as R16 amends 2041.
  - The Tower template's unit tests, wherever the page's inline script is tested: tab rename, the
    stored `home` value, no toast for `overview-changed`.
  - Each e2e suite that drove Home's markup moves to the tree's selectors or to what replaces the
    removed control, in this phase:
    - `spec-2041-two-pane` (test 21; the "without the pane's script" test);
    - `spec-2041-parity`: its parity rows for Stop, Restart, New Shell, copy path, Launch and Recent
      become tests that they are gone and that their routes still answer;
    - `spec-2041-proxy-prefix`;
    - `tower-integration`;
    - `dashboard-bugs`;
    - `pir-1914-ide-link-cloud`: Open IDE becomes the tree's IDE icon;
    - `peers-panel`, `peers-isolation` and `peers-teardown`: Peers now on Machine;
    - `site-manager-off-tower`;
    - `spec-1313-held-count-indicator`, if its match is about Home.

#### Deliverables

- [ ] Page and pane changes; migrated suites.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] No Stop or Restart button anywhere on the page. The routes and `afx` commands still work, and the
  parity suite asserts both.
- [ ] One event stream (2041 test 19 passes).
- [ ] The migrated suites pass on a test Tower. They run one suite at a time, in the background; I ask
  before running the whole e2e set.

#### Test Plan

Unit tests for the pane, then the migrated Playwright suites through `playwright.site-manager.config.ts`
and the existing e2e configs, on throwaway test Towers. Never port 4100 and never `~/.agent-farm`; the
guard is kept; no real harness, only the existing stubs.

---

### Phase 8: End-to-end suite, screenshots and docs

**Dependencies**: Phase 7

#### Objective

Prove the user's path end to end in a browser: rule a decision, open each target, keep place through
live updates, fit at 360 px. Take the four-width screenshots, and bring the docs in step in both trees.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/spec-2045-site-view.test.ts` (new), run through
  `playwright.site-manager.config.ts` on a throwaway Tower.
  - **Real path**: two workspaces made by `makeWorkspaces` and launched with the architect stub, each
    with a Decisions file. One has items `main-1` and `main-2`; the other has `main-1`, to exercise
    duplicate ids. The test:
    - expands a row and rules it through the shared form, then sees the item leave the list and the
      file carry the word;
    - checks that a refusal keeps the draft;
    - rules an item in the dashboard's tab and sees the Site draft held.
  - **Tree states**: `page.route` serves fixed `api/site/agents` reports for states a stub cannot
    produce: builders at a gate, working, idle, finished, asking and exited; two architects; no
    architect; an owner not running.
  - The tests also cover:
    - keyboard use of the tree;
    - a live update (working → asking → working) with expansion, scroll and the focused row kept;
    - the filter;
    - each icon's target in a new tab, locally and under the prefix stand-in, including a builder row's
      IDE icon opening `ide/?folder=<worktree>`;
    - the disabled IDE icon;
    - Start on a stopped workspace;
    - 360 px with no sideways scroll and icons on the right;
    - the pane showing Start only when the Site Manager is not running;
    - the R19a inert-content check in a real browser, with no CSP violation under the prefix stand-in.
- A screenshot test (same file, tagged and skipped unless `CODEV_2045_SCREENSHOTS` is set).
  - It writes 1440, 1024, 700 and 360 px PNGs of a fixture holding every state in the spec's
    screenshot list, to an untracked folder outside the repository.
  - The PR describes them and never attaches them (they show this machine's paths).
- R11: the stand-in checks the URL. Whether the real Codev IDE workbench accepts a worktree folder is
  checked by hand on the owner's Tower only with the architect's go-ahead. Tower's `/ide/` forwarding
  holds no folder allow-list, so it is expected to work.
- Docs, in both trees where both exist:
  - `codev-skeleton/roles/site-manager.md`: the landing page's right side is the Site view;
    workspaces are started, stopped and restarted through the Site Manager or `afx`; the Site
    Manager's own stop and restart are `afx manager stop|restart`.
  - `codev/resources/arch.md`: the landing-page paragraph (Site and Machine tabs, `codevSiteManagerPane.site`,
    the two reads, the decisions cache, the toast rule). The routes list gains `/api/site/agents` and
    `/api/site/decisions`.
  - `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
    `afx site`'s new fields and words; "on the landing page".
  - Any skill or doc that names Home, its cards, Stop or Restart on the page, or the Launch form, found
    by a grep across `codev/`, `codev-skeleton/`, `packages/codev/skeleton` and `.claude/skills`.
- `codev/state/aspir-2045_thread.md`: updated at each phase boundary, committed with the PR.

#### Deliverables

- [ ] The e2e suite, the screenshots (local), the doc updates.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The new suite passes on a test Tower, alongside the migrated 2041 suites.
- [ ] The screenshots exist at the four widths and match the design by eye. Anything off is fixed
  before the PR.
- [ ] A repo-wide grep finds no doc describing Home's cards, Launch, or the page's Stop and Restart.

#### Test Plan

Playwright on a throwaway Tower (stub architect, stand-in IDE, the prefix stand-in with the cloud's CSP).
Docs reviewed by grep.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The bundle grows more than estimated (≈ +125 KB gzip) | Medium | Medium | Measured in Phase 6 against the baseline; the architect is told with numbers before going on |
| React Aria's `treegrid` keyboard model fights the row's links and buttons | Low | Medium | `keyboardNavigationBehavior="tab"` (the mode React Aria's own `NavigationTree` uses); Phase 6 component tests and Phase 8 Playwright drive it |
| Splitting `DecisionsView` changes the tab's behaviour | Medium | High | Move-only refactor; every pre-existing Decisions test must pass unedited (Phase 4 gate) |
| The shared enrichment changes `/api/overview` | Low | High | Extract-only; the overview's tests must pass; the only output change is the additive `pr` field |
| The agents read is slower than budget at 15 running workspaces | Low | Medium | No forge, no backlog or artifact scans; a timed test bounds it; reads are coalesced per page |
| The workspace-views CSS leaks into the page | Medium | Low | Only the Decisions rules are imported; a test checks for selector collisions with `tower.html`'s classes |
| A served `blocked` hides what a gated builder is doing | Medium | Medium | The SDK helper reads the raw facts riding on the same row (Phase 1) |
| Live updates reorder or collapse under the cursor | Medium | Medium | Stable row keys; order changes only on state changes; Playwright checks focus, scroll and expansion |
| Migrating many e2e suites loads the machine | Medium | Low | One suite at a time in the background; ask before any full or parallel run |
| The owner asks for changes on seeing it | Medium | Low | Order, row content and targets each live in one small module (Phase 5) |

## Documentation Updates

- `codev-skeleton/roles/site-manager.md` (the role adopters receive; there is no `codev/roles/` copy).
- `codev/resources/arch.md`: the landing-page paragraph and the routes.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`.
- Anything else a repo-wide grep finds describing Home's cards, Launch or Stop and Restart on the page.
- The review routes any lesson to the hot or cold tier as the spec's process requires.
