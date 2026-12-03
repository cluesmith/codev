# Plan: The Tower page's right panel as a Site view

**Specification**: [codev/specs/2045-tower-page-redesign-the-right-.md](../specs/2045-tower-page-redesign-the-right-.md)

## Executive Summary

The spec's Approach 2. `GET /api/site` stays the machine report and gains only the R12 fields. Two light
machine-scope reads sit beside it:

- `GET /api/site/agents`, for the tree. It is built from the overview's own discovery and serving
  functions and never waits on the forge.
- `GET /api/site/decisions`, every running workspace's `## Open` section, cached per file by
  modification time, size and inode.

The Site tab is a React component in the existing pane bundle, mounted by `tower.html` in place of
Home's markup. It uses:

- React Aria Components' `Tree`: a `treegrid` with `keyboardNavigationBehavior="tab"`, so arrows move
  between rows and expand or collapse them, and Tab enters a row's links and buttons;
- Lucide icons;
- the SDK's state helpers;
- the Decisions tab's own card, form and draft handling, exported from `packages/workspace-views`.

`tower.html` keeps an escape hatch of its own: a plain list of workspaces, for when the bundle is
missing or fails (R19b). The pane's files are served under content-hashed URLs, cached `immutable`
and gzipped (R19c).

The work runs in this order:

1. contracts and helpers;
2. the two server reads;
3. the shared Decisions pieces;
4. the Site view's pure logic, then its UI;
5. the pane files' caching;
6. the page integration;
7. last, the end-to-end suite, docs and the Windows run.

Each phase is a commit on `builder/aspir-2045`. One PR, opened in the Review phase.

**Measured before planning** (2 Dec, esbuild, minified, React external):

| Piece | Gzip |
|---|---|
| Pane bundle today (`site-manager-pane.js`) | 191,826 B (711,783 B raw; CSS 7,605 B) |
| React Aria `Tree` + `TreeItem` + `TreeItemContent` | ≈ 47.9 KB |
| Four Lucide icons (`lucide-react` 1.86.0, ISC, resolved from npm) | ≈ 2.0 KB |
| `renderMarkdown` (markdown-it + DOMPurify), measured through artifact-canvas's built entry with only `renderMarkdown` imported, so tree-shaking is included | ≈ 63.4 KB |
| `workspace-views/styles.css`, whole | 27.9 KB raw |

Expected growth: roughly 115–130 KB gzip, from about 192 KB to about 320 KB. **The architect accepted
this cost (2 Dec)**, on the condition that the pane's files are cached and compressed (R19c). The PR
states the measured sizes before and after.

**The architect's rulings folded in after plan review (2 Dec):**

- the escape hatch (R19b);
- hashed URLs with `immutable` and gzip, and **never a 304 or a 204** (the cloud's proxy cannot pass
  either today) (R19c);
- decision images under the cloud: the cloud will add `blob:` to `img-src`. Here, nothing changes in
  the card's loading; a refused image keeps the card's existing "Image not loaded" note, and a
  stand-in test records today's truth.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Site read contracts and SDK state helpers"},
    {"id": "phase_2", "title": "The decisions read, its parse cache, and the report's decisions fields"},
    {"id": "phase_3", "title": "The agents read and the report's owner field"},
    {"id": "phase_4", "title": "Shared Decisions pieces and the item deep link"},
    {"id": "phase_5", "title": "The Site view's model and reads"},
    {"id": "phase_6", "title": "The Site view in the pane bundle"},
    {"id": "phase_7", "title": "The pane's files under hashed URLs, cached and gzipped"},
    {"id": "phase_8", "title": "The Tower page shows Site, with its escape hatch; Home's controls removed"},
    {"id": "phase_9", "title": "End-to-end suite, screenshots, docs and the Windows run"}
  ]
}
```

## Phase Breakdown

### Phase 1: Site read contracts and SDK state helpers

**Dependencies**: None

#### Objective

Fix the new shapes later phases share, and put the state rules the page needs into the SDK, so the page,
the dashboard and the VS Code sidebar cannot disagree (spec Constraints: "a case the page needs … is added
to the helpers"). The R12 fields on `SiteStatus` land in the phases that fill them (2 and 3), so every
commit type-checks.

#### Files to Create / Modify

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
  (optional and additive; filled in Phase 3).
- `packages/sdk/src/builder-helpers.ts`:
  - `formatAgeWords(iso, now)`: "just now", "12 min", "2 h", "3 d", **beside** `formatAge`, which keeps
    its compact form and its tests.
  - `siteActivityState(agentState, lastDataAt, now)` returning `'working' | 'asking' | 'idle' |
    'exited'` with the time to age it from. It applies the existing `classifyServedState` rule and
    covers two cases the helpers lack today:
    - **A builder at a gate.** Tower serves `blocked` ahead of everything else, but the raw facts still
      ride on the same row (`alive`, `activity`, `activityAt`, `needsInput`; `packages/core/src/agent-state.ts`).
      The helper reads the state from them (R8: "a builder at a gate keeps its own activity state").
      Its time is `activityAt`, else the gate's `since`.
    - **No served state**: the PTY-silence rule (`IDLE_WAITING_THRESHOLD_MS` against `lastDataAt`).
  - `isSiteFinishedBuilder(phase, exited, merged)`: phase `verified` or `complete`, or exited with a
    merged PR (R7). It is a new helper; the private `isFinished` that `agentAttentionState` uses is
    **untouched**, so Spec 1595's `dead` classification does not change.
- Tests: the SDK's builder-helpers test file.

#### Deliverables

- [ ] Contracts above, documented in place.
- [ ] The three SDK helpers; `formatAge` and `isFinished` unchanged.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] `formatAge`'s existing assertions pass unchanged; `formatAgeWords` is covered at each boundary.
- [ ] `siteActivityState` is covered for:
  - each served state;
  - a stale `working`;
  - `backgroundWork`;
  - served `blocked` with each raw activity (`working`, `needs-input`, `idle`, none) and with
    `alive: false`;
  - `dead`;
  - no served state, silent and not silent.
- [ ] `check-types` passes for `@cluesmith/codev-types`, the SDK and `@cluesmith/codev`; the SDK's tests
  and boundary test pass.

#### Test Plan

Unit tests only (vitest), SDK package.

---

### Phase 2: The decisions read, its parse cache, and the report's decisions fields

**Dependencies**: Phase 1

#### Objective

Serve every running workspace's open decisions in one cheap machine-scope read, and give `/api/site` and
`afx site` the per-workspace decisions facts (R12, R13 decisions half, R13a's per-workspace reason).

#### Files to Create / Modify

- `packages/types/src/site-status.ts`: `SiteWorkspace.decisionsFile`, `openDecisions`, `decisionsReason`.
- `packages/codev/src/agent-farm/servers/decisions/parse-cache.ts` (new): `DecisionsParseCache`.
  - Resolves the path with `configuredDecisionsPath(ws, { fresh: false })`, the existing 5 s memo.
    A changed `dashboard.decisionsFile` is therefore picked up within 5 s, and the cache never reads
    config on every poll.
  - Keys each entry on `stat(…, { bigint: true })`'s `mtimeNs`, size and `ino`. Where `ino` is `0n`
    (some Windows file systems), the key is the mtime and size alone.
  - On a hit it only stats the file: no read, no parse.
  - Re-parses on every read a file whose document holds a stamp with `timeOnly` set
    (`DecisionStamp.timeOnly`, the parser's "today" rule), so instants follow the clock across midnight.
  - Reports "no file" (`decisionsFile: false`), an unreadable file or invalid path (`null` and the
    reason), and the document with its problems.
  - Entries for workspaces no longer known are dropped on each read.
- `packages/codev/src/agent-farm/servers/site-decisions.ts` (new): `readSiteDecisions(sources)` builds a
  `SiteDecisionsReport` for running workspaces, one cache instance per Tower process.
- `packages/codev/src/agent-farm/servers/site-status.ts`:
  - `readSiteStatus` fills the three fields for **every known** workspace from the same cache.
  - `SiteStatusSources` gains a `decisions` source, so tests inject it; `towerSiteStatusSources`
    supplies the real one.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `'GET /api/site/decisions'` beside
  `'GET /api/site'`, machine scope, keyed like `/api/site`.
- `packages/codev/src/agent-farm/commands/site.ts`: `afx site` prints "N open decisions" per workspace
  where known; `--json` carries the fields as served.
- Tests: `__tests__/decisions-parse-cache.test.ts` and `__tests__/site-decisions.test.ts` (new), and
  the existing site-status and `afx site` tests extended.

#### Deliverables

- [ ] Cache, read, route, R12 decisions fields, `afx site` output.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] An unchanged file costs one path resolution and one `stat`: the test spies on the file reader
  and the parser and sees neither called on a second read.
- [ ] Re-parsing:
  - a change of mtime, size or inode re-parses;
  - with `ino` `0n`, a change of mtime or size still re-parses;
  - a file with a time-only stamp re-parses on every read, and its instants follow the injected clock
    across midnight.
- [ ] Covered cases:
  - no file;
  - an unreadable file;
  - an invalid or escaping `dashboard.decisionsFile`;
  - `open-missing`, `open-multiple`, `ruled-multiple`;
  - an item with its own problem;
  - ruled items: served, but not counted in `openDecisions`;
  - a stopped workspace: counted in `/api/site`, absent from the decisions read.
- [ ] One workspace's failure leaves the others' answers intact and carries its own reason.
- [ ] Budget, with 50 known and 15 running temp workspaces:
  - each warm read and the R12 work inside `/api/site` is timed, and the figure is recorded in the
    review;
  - the test asserts a generous ceiling of 1 s (median of 5), under the 2 s poll, so it is not flaky on
    a loaded machine;
  - no process is spawned and no network call is made.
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

- `packages/types/src/site-status.ts`: `SiteAgent.spawnedByArchitect`.
- `packages/codev/src/agent-farm/servers/overview.ts`:
  - `parseStatusYaml` keeps the last `pr_history` entry's `pr_number`, beside its `merged`;
    `discoverBuilders` sets `OverviewBuilder.pr`. This is additive: existing readers ignore it.
  - `OverviewCache.peekForgeFacts(workspaceRoot)`: issue titles and open-PR draft flags **from what the
    cache already holds**, both the four-section and the bundled caches, never dispatching a fetch.
    Its result says which facts were unknown.
- The enrichment loop in `handleOverview` is extracted into one shared function (beside it in
  `tower-routes.ts`, or a small module), so the overview and the agents read run the same code:
  - `getRehydratedTerminalsEntry`;
  - `lastDataAt` from the PTY session;
  - `serveAgentState`;
  - `liveArchitects`.
- `packages/codev/src/agent-farm/servers/site-agents.ts` (new): `readSiteAgents(sources)`.
  - Every known workspace, from `getKnownWorkspacePaths` and the instance list, with the NULL-workspace
    (Site Manager) rows filtered out.
  - For each running one: `loadStoredBuilderIdentities`, then `discoverBuilders` filtered to the live
    role ids, then the shared enrichment.
  - Titles from `peekForgeFacts`, else `status.yaml`'s title.
  - Each workspace inside its own `try`, so one failure becomes that workspace's `error`.
  - `ideAvailability(viaTunnel)` for the report's `ide` field. Amended in review (the architect's
    ruling on R13): outside the shared build, per request; over the tunnel, its loopback port check is
    held for 10 s (`siteIdeAvailability`), so it runs at most once per period; locally it connects to
    nothing. `/api/status` keeps its own unheld check.
  - **Shared across callers**: one build in flight at a time, and a settled result reused for 1 s, as
    #2036 does for the overview. So several open pages, or a burst of nudges, cost one build.
- `packages/codev/src/agent-farm/servers/site-status.ts`:
  - `SiteStatusSources` gains a `builderOwners(workspacePath)` source, injectable in tests; the real one
    reads the builders table through `loadStoredBuilderIdentities`.
  - `agentsOf` fills `SiteAgent.spawnedByArchitect` from it.
- `tower-routes.ts`: `'GET /api/site/agents'`.
- Tests: `__tests__/site-agents.test.ts` (new); the overview parser tests extended (`pr_number`), as
  are the site-status tests (`spawnedByArchitect`) and the `afx site --json` test.

#### Deliverables

- [ ] `pr` on overview builders, `peekForgeFacts`, the shared enrichment, the read with its shared build,
  the route, the R12 owner field.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Covered cases:
  - a workspace with no architect;
  - a builder with no recorded owner;
  - a builder whose owner is not running;
  - a stopped workspace (listed, not running, no agents);
  - a cold overview cache: titles from `status.yaml`, `draft: null`, and no fetch (the test asserts the
    forge fetchers are never called);
  - a warm cache: titles and draft flags from it;
  - `pr_history` with several entries: the last one's number and merged;
  - one workspace whose `.builders/` cannot be read: its `error` set, the others intact.
- [ ] Ten concurrent calls produce one build; a call within 1 s of a settled build reuses it.
- [ ] `handleOverview`'s output is unchanged apart from the additive `pr` field; its existing tests
  pass.
- [ ] Budget: 50 known and 15 running temp workspaces with builders; the warm read's time is recorded,
  with a 1 s ceiling (median of 5).
- [ ] `afx site --json` carries `spawnedByArchitect` for builders and `null` for others.
- [ ] The report's IDE check (amended in review): locally no connect; through the tunnel exactly one
  loopback connect per held period, however many reports; ten concurrent checks join one.

#### Test Plan

Unit tests with temp workspaces, a temp `global.db` through the existing test helpers, injected terminal
entries and a spied `OverviewCache`; route test as Phase 2.

---

### Phase 4: Shared Decisions pieces and the item deep link

**Dependencies**: None (the code is independent of Phases 1–3; it is ordered here so Phase 6 can use it)

#### Objective

Let the Site list rule exactly as the Decisions tab does, with the tab's own code (R3), and make one item
addressable from a link (R10), without changing the tab's behaviour.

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
- One wording change in the moved code, approved by the architect: a workspace image the browser
  refuses keeps the existing "Image not loaded" note. Its tooltip becomes "The browser did not show
  this image.", since a policy refusal is not a bad file.
- The card gains a stable anchor, `decisionCardDomId(itemId, scope?)`. It is used for R10's scroll
  target and for the Site list's rows, where the scope keeps two workspaces' `main-1` apart.
- `packages/workspace-views/src/index.ts` exports `DecisionCard`, `HeldDrafts`, `DecisionsHostProvider`,
  `useRulingState`, `decisionCardDomId` and their types.
- `DecisionsView` takes an optional `focusItem` and a callback for when it is consumed.
  - After the first document arrives, it scrolls that card into view and focuses it.
  - An id not in that document is consumed silently.
  - A failed first read keeps the target for the next.
- `apps/web/src/hooks/useTabs.ts`: `?tab=decisions&item=<id>` keeps the item target in state when it
  removes the params, and `App` hands it to `DecisionsView`.
- `apps/web/src/lib/decisionsHost.ts` and `lib/api.ts`: `createDecisionsHost(baseUrl, authHeaders)`,
  the same fetch, rule and image functions with a base.
  - The dashboard's host becomes `createDecisionsHost(getApiBase(), …)`, with the same behaviour.
  - The Site view uses one per workspace (`./workspace/<enc>/`).
- Tests:
  - The existing `packages/workspace-views` tests and `apps/web/__tests__/DecisionsView.dashboard-host`,
    `App.decisions-tab`, `useTabs.decisions` and `fetchDecisions` tests pass **unchanged**. The one
    exception is an assertion on the image tooltip's wording, if one exists, which changes with it.
  - `workspace-views/src/__tests__/one-copy.test.ts` is extended to the new shared modules, so Spec
    1963's one-copy rule holds after the split.
  - New tests cover:
    - the exported pieces: a card in another tree, and two scopes with the same id;
    - the anchor;
    - the `item` deep link: present, absent, unknown, and first read failing;
    - `createDecisionsHost` with a base.

#### Deliverables

- [ ] The split, the exports, the anchor, `focusItem`, the deep link, `createDecisionsHost`.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Every pre-existing Decisions test passes without edits, apart from the tooltip wording above.
- [ ] `?tab=decisions&item=main-3` opens the tab and focuses `main-3`'s card once loaded.
- [ ] `pnpm --filter @cluesmith/codev-workspace-views test` and `check-types`, and the apps/web unit
  tests touched, pass.

#### Test Plan

Unit and component tests (vitest, Testing Library, jsdom).

---

### Phase 5: The Site view's model and reads

**Dependencies**: Phases 1, 2 and 3 (contracts and routes) and 4 (`createDecisionsHost`)

#### Objective

All of the Site view's decisions as small pure functions, each tested without a browser. Ordering, row
content and icon targets stay easy to change when the owner sees the design (spec Risks; the architect's
note).

#### Files to Create / Modify

All new, under `apps/web/src/site/`.

- `siteTree.ts`: builds rows from a `SiteAgentsReport` plus the per-workspace open-decision counts.
  - Owner fallback: none → `main` → "no architect"; an owner that is not running gets a Stopped row.
  - Finished builders fold, one fold per architect.
  - The stopped group, with its "N with open decisions" count.
  - The workspace summary ("3 architects · 4 builders").
  - Chips: "N decisions", "N asking", the gate ("at pr gate · 2 h"), and the PR (number, merged,
    draft).
  - "idle 2 d".
- `siteOrder.ts`: R8a for workspaces, architects and builders. The activity time is *now* while any
  agent works, else the newest `since` (or `lastDataAt`).
- `siteExpansion.ts`: R8b defaults, and remembered expansion in `localStorage`
  (`codev-site-expansion`). Each value is validated; junk, unknown keys and non-booleans fall back to
  the default.
- `siteFilter.ts`: R8c, matching workspace name, architect name, builder id, and issue title or number,
  case-insensitive.
  - A match keeps its ancestors visible and expanded, and a finished builder that matches is shown
    unfolded.
  - No match gives one line.
- `decisionsList.ts`: R2.
  - Membership (unruled items of running workspaces) and identity (workspace, id).
  - Order: instant first; then workspace name; then file position, last first.
  - The recommendation, credited to the id's prefix.
  - File-level problem lines in the tab's words, and unreadable-file lines.
- `machineLine.ts`: R1.
  - The figures and thresholds, and each threshold's words.
  - "not known" and "not checked".
  - "last reading": the input carries the reading's time and the latest read's error as well as the
    `SiteStatus` (codex), so a failed read keeps the last reading and says so.
- `targets.ts`: R9 and R10, one function per row kind and surface.
  - Dashboard: `workspace/<enc>/?tab=…`; `?tab=decisions&item=<id>` for a Decisions row; no tab for a
    row with no live terminal.
  - IDE: the workspace path for workspace, architect and Decisions rows; the worktree for a builder
    row.
  - Every target is relative, so it holds under `/t/<tower>/`, and each carries its accessible name
    ("Open main's terminal in the dashboard").
- `siteReads.ts`: the two reads, coalesced and generation-guarded, never overlapping.
  - **Agents**: re-read on a nudge, on the trailing edge, at most once per second however many nudges
    arrive, with a 15 s backstop.
  - **Decisions**: every 2 s, only while the Site tab is shown and `document.visibilityState` is
    `visible`, and at once after a ruling.
  - **Failure states** (R13a): the first read failing; a later read failing (the last good data kept,
    with its time and the reason); Tower unreachable, reported once.
  - Requests carry the pane's own key headers (`getAuthHeaders` in the pane, not the page's).
- `ageClock.ts`: a 30 s tick for ages, without a read (R8d).
- Tests (new, `apps/web/__tests__/site/*.test.ts`), one file per module above. They cover every logic
  item of the spec's Verification list:
  - ordering, default expansion, the filter;
  - remembered expansion, including malformed and unknown values;
  - the owner fallback and state mapping;
  - Decisions membership, order, tie-breakers and empty state, and duplicate ids across workspaces;
  - the failure states;
  - the machine line's thresholds and its last-reading line;
  - each icon target, locally, under a prefix, and for rows with no live terminal.

#### Deliverables

- [ ] The modules above, with no React and no DOM, except `siteReads.ts` (fetch and timers, injected for
  tests) and `siteExpansion.ts` (storage, injected).
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Every logic item of the spec's Verification list has a named test.
- [ ] Fifty nudges within one second produce at most two agents reads (fake timers).
- [ ] apps/web `check-types` and the new tests pass.

#### Test Plan

Unit tests with fixed reports, an injected clock, injected fetch and storage, and fake timers.

---

### Phase 6: The Site view in the pane bundle

**Dependencies**: Phases 4 and 5

#### Objective

The Site tab's UI: the machine line, the Decisions list with in-place ruling, the tree, the filter and the
legend. It uses the dark Tower palette, is accessible, holds at four widths, and is mountable from the
page through the pane bundle's one global.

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
  - Glyph shapes: ● working, ◆ asking, ○ idle, – stopped, each with a text alternative.
  - The name link and the chips.
  - The two icon buttons, a terminal-like Dashboard icon and a code-like IDE icon; the final choice is
    made by eye. Both are named and carry tooltips. The IDE icon is disabled, with the reason, when the
    IDE server is not available.
  - The finished-builders fold, and the stopped group with Start.
  - Live updates keep row keys stable, so expansion, focus and scroll hold.
- `apps/web/src/site/site.css`: everything scoped under `.codev-site`.
  - The palette from the mockup, with contrast checked (R20).
  - Wrapping at narrow widths, with the icons kept on the right (R21).
  - The `--codev-wv-*` tokens mapped for the shared card.
- **Styles of the shared card.** The bundle imports `workspace-views/styles.css` **whole** (27.9 KB raw;
  the PR states its share). Splitting it would break `styles-tokens.test.ts`'s one-file scan, and
  copying rules out of it is the drift Spec 1963 forbids. A test checks that no class selector in the
  built CSS matches a class `tower.html` uses outside the Site root, so the import cannot restyle the
  page.
- `apps/web/src/pane/paneApi.tsx` and `main.tsx`: the existing global `window.codevSiteManagerPane`
  gains `site: { mount(element, host), update(input), nudge(event) }`. It stays the bundle's **one**
  global: Spec 2041's pane test asserts that, and it stands.
  - `host` carries the page's own `openIde(folder)`, which keeps the key-gated cookie mint in one
    place, plus `startWorkspace(path)` and `selectTab(id)`.
  - `update` carries:
    - the latest `SiteStatus`, with its reading time and the latest read's error;
    - the cloud status;
    - peer warnings;
    - the IDE's availability;
    - whether the Site tab is shown.
- Tests (new, `apps/web/__tests__/site/SiteView.test.tsx` and siblings):
  - keyboard: arrows, right and left, Home and End, and Tab into a row's buttons;
  - every icon named;
  - a ruling through the shared form posts to `workspace/<enc>/api/decisions/rule`;
  - held drafts;
  - failure lines;
  - an image that fails to load shows the card's note, and the item can still be ruled;
  - R19a: an item carrying `<script>`, an `onerror` handler and a `javascript:` link renders inert in
    the Site list;
  - R20: every text colour the panel uses has a computed contrast of at least 4.5:1 against its
    background;
  - the pane API's `site` methods;
  - the CSS collision check.

#### Deliverables

- [ ] The components, CSS and pane API extension; dependencies added.
- [ ] Bundle built: one script and one stylesheet; no `eval`, `new Function`, `data:` fonts or other
  host; sizes recorded against the baseline above.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The existing pane suite (`apps/web/__tests__/SiteManagerPane.test.tsx`) passes.
- [ ] The new component tests pass, including R19a, the contrast check and the CSS collision check.
- [ ] `vite build -c vite.pane.config.ts` succeeds, and the bundle check passes.
- [ ] If the measured growth is well above this plan's estimate, the architect is told, with the
  numbers, before going on.

#### Test Plan

Component tests (vitest, Testing Library, jsdom). Layout is verified in Phase 9's Playwright run.

---

### Phase 7: The pane's files under hashed URLs, cached and gzipped

**Dependencies**: None (server-side; placed here, before the page swap that makes the files large)

#### Objective

R19c: a page load after the first costs no download of the pane's files, and the first is gzipped.
Nothing depends on conditional requests, which the cloud's proxy cannot answer today.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/pane-assets.ts` (new): `PaneAssets`.
  - For each name in `PANE_FILES`, it holds the file's bytes, a content hash (SHA-256, first 16 hex
    characters) and its gzip, computed **once per version of the file**.
  - A version is identified by mtime, size and inode, checked with one `stat` per request. A rebuilt
    file is noticed without restarting Tower.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`:
  - **`handlePaneRoute`**:
    - `?v=<hash>` matching the current hash answers
      `Cache-Control: public, max-age=31536000, immutable`;
    - no `v`, or a stale one, answers `no-cache`, so a page from before an upgrade never pins new
      bytes under an old URL;
    - with `Accept-Encoding` accepting gzip, the answer is the gzip with `Content-Encoding: gzip`;
      otherwise it is the plain bytes;
    - every answer carries `Vary: Accept-Encoding`;
    - it never answers 304 or 204.
  - **`handleDashboard`**: the template's two pane references (`pane/site-manager-pane.css`,
    `pane/site-manager-pane.js`) are rewritten to carry `?v=<hash>`, as `injectWebKey` already
    rewrites a placeholder. A missing pane file leaves its reference bare, so the page's
    missing-script handling still applies.
  - `isPublicRoute` keeps the pane's two exact names public, query included.
- Tests:
  - `__tests__/spec-2041-pane-route.test.ts` extended, or a new `pane-assets.test.ts`:
    - the hashed URL answers immutable and the bare one no-cache;
    - a stale hash answers no-cache;
    - gzip when accepted and plain when not, each with `Vary`, and the gzip decompresses to the plain
      bytes;
    - the gzip is computed once: the compressor is spied on across repeated requests;
    - after the file's bytes change, the page's reference changes and the new hash answers;
    - no answer is 304 or 204.
  - Through the prefix stand-in, in Phase 9's e2e suite: both encodings under `/t/<tower>/`.

#### Deliverables

- [ ] `PaneAssets`, the route and template changes.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The tests above pass; Spec 2041's pane-route tests still pass, the 404 and 405 cases included.

#### Test Plan

Unit and route tests on a temp `dashboard-dist`; the prefix case in Phase 9.

---

### Phase 8: The Tower page shows Site, with its escape hatch; Home's controls removed

**Dependencies**: Phases 6 and 7

#### Objective

The page itself:

- Home is renamed Site and the view is mounted;
- the escape hatch is kept in the page;
- what R15 removes is removed;
- Peers moves to Machine;
- the toast per event is fixed;
- the Site Manager pane offers Start only when the Site Manager is not running.

#### Files to Create / Modify

- `packages/codev/templates/tower.html`:
  - The tab strip reads "Site"; a remembered `home` reads as `site` (R18).
  - **Mounting.** The Site tab's element is mounted through `codevSiteManagerPane.site`. It is mounted
    even with `?pane=tabs`, where the Site Manager's own pane is not attached.
  - **The escape hatch (R19b).** The page shows it, under one line ("The Site view could not be
    shown: <reason>"), when:
    - the pane's script is missing;
    - its global lacks `site` (the stub in `spec-2041-two-pane` has none);
    - `site.mount` throws;
    - `site.update` throws.
    The hatch is rendered by the page's own small function from `/api/status`'s instances: running
    workspaces as links to their dashboards in another tab, and stopped ones each with a Start button
    through `launchPath`. No tree, no decisions, no icons. The guard never lets a TypeError take the
    right pane down.
  - **Feeding the view.** The page hands it:
    - `/api/site` on each reading, with the reading's time and the error of a failed read;
    - the cloud status;
    - the IDE's availability from `/api/status`;
    - peer warnings from `refreshPeers`;
    - a nudge per event.
  - `/api/site` is polled while **either** the Site tab or the Machine tab is shown and the page is
    visible, at the existing 10 s cadence (codex). Home's own summary poll is removed, so it is
    replaced, not added to.
  - `overview-changed` no longer toasts or notifies; its nudge refreshes the Site tab (R15). Other
    events toast as today.
  - Removed, with their CSS (R15):
    - Home's markup and `renderSiteSummary`;
    - `renderInstance` and `renderRecentItem`;
    - the Launch form and the `/api/browse` autocomplete;
    - `stopInstance` and `restartInstance`;
    - the copy-path button;
    - the New Shell row.
  - Kept: `launchPath`, as the view's `startWorkspace` and the hatch's Start; and `openIde`,
    `ideTargetUrl` and `ideFolderUriPath`.
  - The Peers panel's markup and code move into the Machine tab, below what is there (R14).
- `apps/web/src/pane/SiteManagerPane.tsx`, and `siteManagerStore.ts` if it holds the actions:
  - Start only for `stopped`, `off` ("Start for this session") and `failed`, each with its reason.
  - No buttons for starting, running or not ready (R16).
- Tests:
  - `apps/web/__tests__/SiteManagerPane.test.tsx`: the controls table as R16 amends 2041.
  - `__tests__/peer-panel-template.test.ts`: the Peers markup's new place in the Machine tab.
  - The Tower template's unit tests, wherever the page's inline script is tested:
    - the tab rename and the stored `home` value;
    - no toast for `overview-changed`;
    - the hatch's guard: no script, no `site`, `mount` throws, `update` throws.
  - Every e2e suite and helper that drove Home's markup, the pane's Stop, or the `/api/site` cadence
    moves to the tree's selectors or to what replaces the removed control, in this phase:
    - `e2e/site-manager-page.ts`: the shared helper asserting a `Home` tab (line ~92), used by four
      suites;
    - `spec-2041-machine-tab`: its Home panel, its tab and the fallback "to Home", and its `/api/site`
      read-cadence assertions (~230–261), recounted for the poll above;
    - `spec-2041-pane`: "Stop and Start work" (~131–155) becomes Start-only, with stop and restart
      through `afx manager` or the route;
    - `spec-2041-two-pane`:
      - test 21;
      - "without the pane's script", which now asserts the hatch;
      - the throwing-`update` stub, which now asserts the hatch and a working Machine tab;
    - `spec-2041-parity`: its rows for Stop, Restart, New Shell, copy path, Launch and Recent become
      tests that those controls are gone and that their routes still answer;
    - `spec-2041-proxy-prefix`;
    - `tower-integration`;
    - `dashboard-bugs`;
    - `pir-1914-ide-link-cloud`: Open IDE becomes the tree's IDE icon;
    - `peers-panel`, `peers-isolation` and `peers-teardown`: Peers is now on Machine;
    - `site-manager-off-tower`;
    - `spec-1313-held-count-indicator`, if its match is about Home.

#### Deliverables

- [ ] Page and pane changes, the hatch, migrated suites.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] No Stop or Restart button anywhere on the page; the routes and `afx` commands still work, and the
  parity suite asserts both.
- [ ] One event stream (2041 test 19 passes).
- [ ] With the pane's script blocked, the Site tab shows the hatch's list. A workspace link opens that
  workspace's dashboard in another tab, and Machine works.
- [ ] The migrated suites pass on a test Tower. They run one suite at a time, in the background; I ask
  before running the whole e2e set.

#### Test Plan

- Unit tests for the pane and the template.
- The migrated Playwright suites, through `playwright.site-manager.config.ts` and the existing e2e
  configs, on throwaway test Towers.
- Never port 4100 or `~/.agent-farm`; the guard is kept; no real harness, only the existing stubs.

---

### Phase 9: End-to-end suite, screenshots, docs and the Windows run

**Dependencies**: Phase 8

#### Objective

Prove the user's path end to end in a browser: rule a decision, open each target, keep place through
live updates, fit at 360 px, and get in through the hatch. Then take the four-width screenshots, bring
the docs in step in both trees, and run the Windows workflow.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/spec-2045-site-view.test.ts` (new), run through
  `playwright.site-manager.config.ts` on a throwaway Tower.
  - **The real path.** Two workspaces made by `makeWorkspaces` and launched with the architect stub,
    each with a Decisions file. One has `main-1` and `main-2`; the other has `main-1`, so ids
    collide. The test:
    - expands a row and rules it through the shared form; the item leaves the list and the file
      carries the word;
    - sees a refusal keep the draft;
    - rules an item in the dashboard's tab, and sees the Site list's draft held.
  - **Tree states.** `page.route` serves fixed `api/site/agents` reports for states a stub cannot
    produce: builders at a gate, working, idle, finished, asking and exited; two architects; no
    architect; an owner not running. Against them the test checks:
    - keyboard use of the tree;
    - a live update (working → asking → working) with expansion, scroll and the focused row kept;
    - the filter;
    - each icon's target in a new tab, locally and under the prefix stand-in, including a builder
      row's IDE icon opening `ide/?folder=<worktree>`;
    - the disabled IDE icon;
    - Start on a stopped workspace;
    - 360 px with no sideways scroll and the icons on the right;
    - the pane showing Start only when the Site Manager is not running.
  - **R19a**: the inert-content check in a real browser, with no CSP violation under the prefix
    stand-in.
  - **The image under the cloud's policy**: a Decisions item carrying a workspace image, under the
    prefix stand-in. The test asserts today's truth: the image is refused, the "Image not loaded"
    note stands in its place, and the item can still be ruled. A comment names the cloud's proposed
    change adding `blob:` to `img-src`, which will flip it.
  - **R19b**: with the pane's script blocked by `page.route`, the hatch lists the running workspaces.
    Following a link opens that workspace's dashboard in another tab, and Start works on a stopped
    one.
  - **R19c**: through the prefix stand-in, the hashed pane URL answers `immutable`, gzipped when
    accepted, and the bare URL answers `no-cache`.
- A screenshot test in the same file, tagged and skipped unless `CODEV_2045_SCREENSHOTS` is set.
  - It writes 1440, 1024, 700 and 360 px PNGs of a fixture holding every state in the spec's
    screenshot list, to an untracked folder outside the repository.
  - The PR describes them and never attaches them (they show this machine's paths).
- R11: the stand-in checks the URL. Whether the real Codev IDE workbench accepts a worktree folder is
  checked by hand on the owner's Tower, and only with the architect's go-ahead. Tower's `/ide/`
  forwarding has no folder allow-list, so it is expected to work.
- Docs, in both trees where both exist:
  - `codev-skeleton/roles/site-manager.md`:
    - the landing page's right side is the Site view;
    - workspaces are started, stopped and restarted through the Site Manager or `afx`;
    - the Site Manager's own stop and restart are `afx manager stop|restart`.
  - `codev/resources/arch.md`:
    - the landing-page paragraph: the Site and Machine tabs, `codevSiteManagerPane.site`, the hatch,
      the two reads, the decisions cache, the hashed and gzipped pane files, and the toast rule;
    - the routes list gains `/api/site/agents` and `/api/site/decisions`.
  - `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
    `afx site`'s new fields and words, and "on the landing page".
  - Any skill or doc that names Home, its cards, Stop or Restart on the page, or the Launch form, found
    by a grep across `codev/`, `codev-skeleton/`, `packages/codev/skeleton` and `.claude/skills`.
- **The Windows workflow** (spec Verification; this touches Tower's routes and static serving), run on
  the branch:
  `gh workflow run windows.yml --ref builder/aspir-2045 -f purpose='Spec 2045: site reads, decisions cache, pane asset caching and gzip, Tower page' -f suites=true`.
  The run is linked in the PR.
- `codev/state/aspir-2045_thread.md`: updated at each phase boundary and committed with the PR.

#### Deliverables

- [ ] The e2e suite, the screenshots (local), the doc updates, the Windows run.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The new suite passes on a test Tower, alongside the migrated 2041 suites.
- [ ] The screenshots exist at the four widths and match the design by eye; anything off is fixed
  before the PR.
- [ ] A repo-wide grep finds no doc describing Home's cards, Launch, or the page's Stop and Restart.
- [ ] The Windows workflow is green on the branch's head, or any failure is explained and fixed.

#### Test Plan

Playwright on a throwaway Tower: the stub architect, the stand-in IDE, and the prefix stand-in with
the cloud's CSP. Docs are reviewed by grep.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The bundle grows more than estimated (≈ +125 KB gzip) | Medium | Medium | Measured in Phase 6 against the baseline; the architect is told with numbers before going on |
| `renderMarkdown` pulls more of artifact-canvas than measured | Low | Low | Already measured through the built entry with only `renderMarkdown` imported (63.4 KB gzip); Phase 6 re-measures in the real bundle |
| React Aria's `treegrid` keyboard model fights the row's links and buttons | Low | Medium | `keyboardNavigationBehavior="tab"`, the mode React Aria's own `NavigationTree` uses; Phase 6 component tests and Phase 9 Playwright drive it |
| Splitting `DecisionsView` changes the tab's behaviour | Medium | High | Move-only refactor; every pre-existing Decisions test must pass unedited, apart from the one approved tooltip; `one-copy` extended |
| The shared enrichment changes `/api/overview` | Low | High | Extract-only; the overview's tests must pass; the only output change is the additive `pr` field |
| The agents read loads Tower's event loop (synchronous file work) | Medium | Medium | Server-side shared build with 1 s reuse; the client reads at most once a second; no forge, backlog or artifact scans; timed test |
| The workspace-views CSS restyles the page | Medium | Low | A test checks the built CSS's class selectors against `tower.html`'s classes outside the Site root |
| A served `blocked` hides what a gated builder is doing | Medium | Medium | The SDK helper reads the raw facts riding on the same row (Phase 1) |
| Live updates reorder or collapse under the cursor | Medium | Medium | Stable row keys; order changes only on state changes; Playwright checks focus, scroll and expansion |
| The bundle fails, leaving no way in | Low | High | The page's own hatch (R19b), tested with the script blocked |
| A stale or missing hash pins old bytes | Low | Medium | `immutable` only when `v` matches the current hash; otherwise `no-cache`; tested |
| Decision images are refused under the cloud's policy | Certain today | Low | The cloud's own change (`blob:` in `img-src`); here the card's note stands in, and a test records it |
| Migrating many e2e suites loads the machine | Medium | Low | One suite at a time in the background; ask before any full or parallel run |
| The owner asks for changes on seeing it | Medium | Low | Order, row content and targets each live in one small module (Phase 5) |

## Documentation Updates

- `codev-skeleton/roles/site-manager.md`: the role adopters receive; there is no `codev/roles/` copy.
- `codev/resources/arch.md`: the landing-page paragraph and the routes.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`.
- Anything else a repo-wide grep finds describing Home's cards, Launch, or Stop and Restart on the page.
- The review routes any lesson to the hot or cold tier, as the spec's process requires.
