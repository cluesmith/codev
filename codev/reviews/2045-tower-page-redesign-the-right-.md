# Review: The Tower page's right panel as a Site view

## Summary

The Tower landing page's right panel is now a **Site** tab: a machine line, one Decisions list of
every running workspace's open items (ruled in place through the Decisions tab's own card, draft
store and route), and a workspace → architect → builder tree with two open icons per row
(dashboard, Codev IDE), built as a React view in the Site Manager's pane bundle and fed by two new
machine-scope reads, `GET /api/site/agents` and `GET /api/site/decisions`. Home's cards, Stop,
Restart, New Shell, the Launch form and Recent are gone; the page keeps an escape hatch of its own
when the bundle is missing or fails. Nine plan phases and three PR review rounds, 52 `[Spec 2045]`
commits, 144 files (+19,004 / −2,717, of which tests +8,914), as of code head 6a54a845b.

## Spec Compliance

- [x] **R1** Machine line: load against CPUs, memory, lowest free disk, Codev version, harnesses,
  "Machine details"; warnings in colour and words at the ruled thresholds; "not known" muted; a
  failed read keeps the last reading and says so (model phase 5, view phase 6, wiring and shape
  check phase 8).
- [x] **R2** One list of every running workspace's unruled `## Open` items, by the tab's parser,
  identity (workspace, id), deterministic order, file problems in the tab's words; no gate or
  question rows (read phase 2, model phase 5, view phase 6).
- [x] **R3** Rows expand in place to the shared `DecisionCard`, ruling through
  `POST workspace/<enc>/api/decisions/rule`; one draft store per workspace; held drafts at the top
  with Discard, including a new held reason for a workspace that stopped (phases 4, 6).
- [x] **R4** Re-read every 2 s only while Site is shown and the page visible, at once after a
  ruling (aborting the read in flight) (phase 5).
- [x] **R5–R7** Workspace, architect and builder rows; owner fallback (`main`, "no architect",
  a not-running owner in the Stopped state); gate and PR chips; finished-builder folds; the
  stopped group with "N with open decisions" and Start (model phase 5, view phase 6).
- [x] **R8, R8a–d** States through the SDK helpers as glyph and word (a gated builder read from the
  raw facts, new helper `siteActivityState`); order; default and remembered expansion; filter;
  live updates keeping expansion, scroll and focus; ages ticking without a read (phases 1, 5, 6;
  live and keyboard behaviour in a browser, phase 9).
- [x] **R9** Two icons on every workspace, architect, builder and Decisions row, named, each target
  one tested function; disabled IDE icon with its reason; rows with no terminal keep both
  (phases 5, 6). Stopped-workspace rows carry none: the architect ruled (3 Dec, PR review) that a
  stopped row is name, chips and Start, as the issue says, and R7 and R9 are amended to say so.
- [x] **R10** `?tab=decisions&item=<id>` on the dashboard, with a stable card anchor (phase 4).
- [x] **R11** A builder's worktree as the IDE's folder: the target is built and tested (the IDE
  icon opens the worktree, locally and under the prefix stand-in), and the hand check on the real
  workbench passed (3 Dec, with the architect's go-ahead and limits). Opened through the owner's Tower
  by the page's own mint and `ideTargetUrl`, the workbench took this builder's worktree as its folder:
  the window is titled `aspir-2045 — Codev`, the Explorer lists the worktree, the Codev sidebar
  reads "Connected", and it opened in Restricted Mode with no trust prompt and no error. Own
  Playwright profile; no terminal, extension or setting; nothing started or stopped; screenshot kept
  local.
- [x] **R12** `decisionsFile`, `openDecisions`, `decisionsReason` per workspace and
  `spawnedByArchitect` per builder agent in `SiteStatus`, `afx site --json` and `afx site`
  (phases 2, 3).
- [x] **R13** The two reads, built from the overview's own functions, forge-free, shared per burst,
  the parse cache by mtime, size and inode; amended by the architect's ruling to allow one held
  (10 s) loopback check of the IDE's port for tunneled requests. Budget at 50 known / 15 running:
  decisions 0.6 ms warm / 21 ms cold, agents 6.1 ms warm / 7.2 ms cold, `/api/site` with R12
  1.7 ms warm (phases 2, 3).
- [x] **R13a** First, later and per-workspace read failures; "unreachable" said once, combining
  the reads with the page's event stream (phases 5, 6).
- [x] **R14** Peers under the Machine tab; its warnings in the machine line (phase 8).
- [x] **R15** Stop, Restart, New Shell, copy path, Launch form, autocomplete and Recent removed
  with their code; routes and `afx` commands kept; `overview-changed` no longer toasts (phase 8).
- [x] **R16** The Site Manager pane offers Start only while not running (phase 8).
- [x] **R17** Footer legend and "ask the Site Manager on the left" (phase 6).
- [x] **R18** Tab renamed Site; a stored `home` reads as Site (phase 8).
- [x] **R19** React view in the pane bundle, React Aria Components `Tree` and Lucide icons, pinned,
  tree-shaken; one script and one stylesheet; no eval, no `data:` font, no other host. Sizes:
  JS 711,783 → 1,067,158 B raw, **191,826 → 317,218 B gzip**; CSS 7,605 → 52,256 B raw,
  **2,680 → 9,674 B gzip** (phase 6, re-measured on the PR head).
- [x] **R19a** Item content inert: `<script>`, `onerror` and a `javascript:` link proven inert in
  the Site list under the stand-in's CSP (phases 6, 9). The PR review found markup that fetched
  outside the workspace image route or restyled the page (`<picture>` sources, media, `<table
  background>`, SVG, `<input type=image>`, inline `url()`, `<style>` elements). By the architect's
  ruling the shared card now passes item HTML through an allow list of what markdown writes, so
  `<img src>` is the only attribute that fetches, and R19a is amended: an http(s) `<img>` loads as
  the Decisions tab loads it (#1938), the tradeoff stated. The only class kept is a code block's
  `language-*`, so an item cannot take one of the page's own. Raw presentational tags outside the
  list (`b`, `i`, `u`, `mark`, `small`, `abbr`, `figure`, `dl`) lose their formatting and keep their
  text; nothing uses them today, and adding one later is a one-word change (review).
- [x] **R19b** The page's own escape hatch: running workspaces as dashboard links, stopped ones
  with Start, shown when the script is missing, has no `site`, or the view fails at mount, update,
  nudge or render (phase 8; Playwright with the script blocked, phases 8 and 9).
- [x] **R19c** Pane files at `?v=<hash>`, immutable when current, no-cache otherwise, gzipped once
  per version with `Vary`, never 304 or 204 (phase 7; raw HTTP through the stand-in, phase 9).
- [x] **R20** Treegrid semantics, arrow keys, Home/End, visible focus, named icons, glyph plus
  word, contrast ≥ 4.5:1 checked from `site.css`'s palette (phase 6; keyboard in a browser,
  phase 9).
- [x] **R21** 1440, 1024, 700 and 360 px; rows wrap with their icons at the right; no sideways
  scroll (phase 6; the wrapped-row alignment fixed in phase 9 after looking at the screenshots).
- [x] **R22** Both trees and the docs: the Site Manager's role, `arch.md`, both `agent-farm.md`,
  the afx skill's four copies, `testing-guide.md` (phase 9).
- [x] **Verification**: unit tests for every listed area (phases 1–6, 8); site reads for no
  architect, no recorded owner, a stopped workspace, a cold cache, no / unreadable / malformed
  Decisions file and ruled items (phases 2, 3); Playwright `spec-2045-site-view` (17 passed, 1
  opt-in screenshot test) and the Spec 2041 suites (two-pane 8, parity 14, proxy-prefix 5, pane
  2, machine-tab 7) (phases 8, 9); the image refused under the cloud's `img-src` with "Image not
  loaded" and the item still ruled (phase 9).
- [x] **Screenshots** at the four widths plus two filtered views and an asking builder at 700 px,
  taken locally and not attached (they show this machine's paths) (phase 9).
- [x] **Windows workflow** on the branch: run 47046346597 green on 47981d7ab (phase 9). On the
  code head 6a54a845b, which carries every code change of the PR reviews and the `main` merge:
  Windows run 47055145791 green (unit tests, CLI tests, install verification, both probes), and
  dashboard-e2e run 47055149871 green (`tower-integration`, `dashboard-bugs`), with the PR's own
  checks green. Commits after 6a54a845b touch only docs and porch's `status.yaml`.

## Deviations from Plan

- **Phase 1.** `isSiteFinishedBuilder` takes an object and also checks `protocolPhase` (the display
  `phase` prefers the plan-phase id, so it would never read `verified`). `siteActivityState` returns
  a reading carrying `needsInput`, because asking rows print what is asked. `SiteDecisionsWorkspace`
  gained `filePath` so an unreadable file still names its path (`filePath` = `open.path`, asserted).
- **Phase 2.** `decisionsReason` is set for "no file" too, since R12 says it explains why either
  figure is null; `afx site` prints nothing for a workspace with no file.
- **Phase 3.** R13 amended by the architect's ruling (a held loopback IDE check through the cloud;
  `HeldPortCheck`, `siteIdeAvailability`). Refactors the plan did not name, needed to share the
  overview's code: `live-agents.ts` moved out of `tower-routes.ts`, `listWorkspaceBuilders`
  extracted from `buildOverview`, `shared-builds.ts` from the #2036 overview cache (Tower's hook
  renamed `dropSharedBuilds()`), `OverviewCache.peekForgeFacts`, and `discoverBuilders`'
  `ifUnreadable: 'empty' | 'throw'`.
- **Phase 4.** The markdown link and image handler moved from the view's root onto
  `DecisionsMarkdown`'s root, so a card outside the tab still routes through its host.
  `useRulingState` takes a fourth argument for the document a ruling returns; its store is typed on
  `Pick<DecisionsDocument, 'items'>`.
- **Phase 5.** Choices where the spec is silent, all recorded in the thread: row keys as kind plus
  JSON parts; "no architect" last among architects; stopped workspaces by open decisions, last
  used, name. Asking rows use `describeNeedsInput`'s words, not the mockup's "wants permission:"
  (the architect's ruling; spec R6 amended).
- **Phase 6.** The IDE's availability comes from the agents read (`SiteAgentsReport.ide`), not from
  `/api/status` through `update()` as the plan said: one source, on the rows' own cadence (R13
  agrees). Component files are `MachineLineView.tsx` and `SiteTreeView.tsx`, because
  `MachineLine.tsx` would differ from phase 5's `machineLine.ts` only in case, one file on macOS.
  One ruling store per workspace renders its cards into the interleaved rows through portals. A new
  held reason, `'workspace-stopped'`, replaces the store's `fileMissing` boolean with a reason.
  `DECISIONS_POLL_MS` is now exported from workspace-views (its one-copy test forbade the copy).
- **Phase 7.** The page's pane references are rewritten by their quoted attribute
  (`"pane/<name>"`); `PaneAssets` lives in a module-level map by pane directory, not a new
  `RouteContext` field. An existing but unreadable pane file now answers 500 (was 404); a missing
  one is still 404.
- **Phase 8.** The pane contract gained `host.showFallback(reason)` and `site.unmount()` (codex's
  review: React's asynchronous render failures never reached the page's try/catch). The Spec 0094
  mobile checks of Home's cards in `tower-integration` went with the cards; phase 9 covers 360 px.
- **Phase 9.** None from the plan. Fixes found while doing it: the hatch's focus on a status poll,
  wrapped-row alignment (by eye), and stale docs (below).
- **Stopped-workspace rows have no icons.** Built to R7; the architect ruled (PR review, 3 Dec) that
  R9's "every workspace row" was loose wording, and R7 and R9 now say a stopped row is name, chips
  and Start.
- **Not re-reviewed at their phase**: e1d1bdfe3 (phase 5's last fix, landed at porch's
  3-iteration ceiling; listed by the architect's order) and 23e097b02 (Claude's small phase 6
  notes, taken after its approval).

**Adjacent fixes made in place**: `mountSiteManagerPane()`'s first `pane.update` now goes through
the guarded path (a throwing pane had aborted `mountPanes()`); the hatch no longer drops keyboard
focus on every status poll; `afx workspace remove`'s dry-run said a workspace "leaves Recent", now
"is no longer listed"; `testing-guide.md`'s example drove the removed Launch form on port 4100; the
Decisions card, shared with the dashboard's tab, let item markup fetch outside the workspace image
route or restyle the page (`<picture>` sources, media, `<table background>`, SVG, `<input
type=image>`, inline `url()`, `<style>` elements, page classes); it now passes item HTML through an
allow list of what markdown writes (found in the PR review; one test per refused kind). And the
pre-review lists test that `main` gained in PR #2058 compared checked-out Markdown with LF, so it
failed on every Windows checkout (CRLF); it now compares as LF, test only, in its own commit
(9cb274745, the architect's ruling).

## Consultation Feedback

Lanes: **Codex** and **Claude**, as `.codev/config.json` configures (`porch.consultation.models`);
Gemini is not a lane in this repository. No `CONSULT_ERROR`. Seven Claude reviews (specify; phase 1
iter 1; phase 5 iters 1–3; phase 6 iter 1; phase 8 iter 1) carry the #1649 tripwire: in each the
writer was this builder, changing the tree (mostly fixing Codex's finding) while Claude's slower
lane was still reading. The
notes were checked against the tree afterwards; see Lessons.

### Specify (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: failure behaviour of the two reads undefined → **Addressed**: R13a.
- **Concern**: decision identity must be workspace-scoped → **Addressed**: R2 Identity.
- **Concern**: held drafts vs items leaving the list → **Addressed**: R3, held at the top.
- **Concern**: incomplete ordering → **Addressed**: R2 Order with tie-breakers.
- **Concern**: malformed files inconsistent → **Addressed**: each case defined in R2.
- **Concern**: icons on rows with no terminal → **Addressed**: R9.

#### Claude (REQUEST_CHANGES)
- **Concern**: cached parse vs date-less stamps → **Addressed**: R13 Caching.
- **Concern**: R12 counts every workspace, the list only running ones → **Addressed**: stated;
  stopped rows carry the count.
- **Concern**: reconciliation needs the full `## Open`; per-workspace drafts → **Addressed**.
- **Concern**: unnamed activity field → **Addressed**: R8a activity time.
- **Concern**: R10 anchor and timing → **Addressed**.
- **Concern**: amend Spec 2041 by name → **Addressed**: R16.
- **Concern**: cost claim → **Addressed**: a measured budget.
- **Concern**: `formatAge` word form → **Addressed**: beside, not instead.
- **Concern**: security criterion → **Addressed**: R19a.
- **Concern**: route names and contract location → **Addressed**.
- **Concern**: new dependencies → **N/A**: no change asked; measured and escalated.

### Plan (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the machine line's last reading and `/api/site` polling after Home goes →
  **Addressed**: phases 5, 6, 8.
- **Concern**: workspace-views exports one stylesheet → **Addressed**: imported whole, with a test
  of its selectors against `tower.html`'s classes.
- **Concern**: no phase runs the Windows workflow → **Addressed**: phase 9.

#### Claude (REQUEST_CHANGES)
- **Concern**: `blob:` images under the cloud's CSP → **Addressed**: escalated; the cloud's fix;
  a stand-in test records today's truth.
- **Concern**: phase 1 not compiling alone; spawner source → **Addressed**.
- **Concern**: suites missing from the plan → **Addressed**: all listed in phase 8.
- **Concern**: no cadence floor on the agents read → **Addressed**: client trailing edge and
  server shared build.
- **Concern**: stylesheet mechanism; smaller points → **Addressed**.

### Phase 1 (Rounds 1–2)

- **Codex R1 (REQUEST_CHANGES)**: a gated reading aged from `lastDataAt` instead of `activityAt`,
  else the gate's `since` → **Addressed**.
- **Claude R1 (COMMENT)**: no path for an unreadable file → **Addressed** (`filePath`); gated
  no-report age → **Addressed**; phase 4 typing → **Addressed** in phase 4; `formatAgeWords`
  parsing a string → **Addressed** (`ageParts`); untested branches → **Addressed**; signature
  deviations unrecorded → **Addressed** (thread).
- **Round 2**: both APPROVE. Claude's non-blocking notes (`filePath` invariant, JSDoc placement)
  → **Addressed** in phase 2.

### Phase 2 (Round 1)

- **Codex**: APPROVE, no concerns.
- **Claude (APPROVE)**: shared cached document without a no-mutation note, cold figures not
  recorded, `isMissing` null guard, a short source array failing silently → all **Addressed**.

### Phase 3 (Rounds 1–2)

- **Codex R1 (REQUEST_CHANGES)**: the tunneled IDE check is a network call against R13 →
  **Addressed** by the architect's ruling: R13 amended, the check held 10 s, the full tunneled path
  tested over a real socket.
- **Claude R1 (APPROVE)**: an unreadable `.builders/` hid the live architects → **Addressed**;
  architect tab id doc → **Addressed**; rehydration outside the timed budget → **N/A**, recorded
  (it is `getInstances`' per-workspace cost, as for `/api/status`); `progress` on the row →
  **Rebutted**: kept, as the plan lists it.
- **Round 2**: both APPROVE. Claude's nits (route test mock, `HeldPortCheck` guard) →
  **Addressed**; Windows path spelling → **Addressed** in phase 5.

### Phase 4 (Round 1)

- **Codex**: APPROVE, no concerns.
- **Claude (COMMENT)**: markdown styles keyed on `.decisions-view` → **Addressed**; held-draft
  pointer wording → **Addressed**; private anchoring rule → **Addressed**
  (`decisionCardKeys`); deep-linked card focus ring → **Addressed** (`data-linked`).

### Phase 5 (Rounds 1–3; closed by porch's force-advance at its ceiling)

- **Codex R1 (REQUEST_CHANGES)**: only the outer report shape checked → **Addressed**
  (`reportShapes.ts`); "No harness installed" against R1 → **Addressed**.
- **Codex R2 (REQUEST_CHANGES)**: Q&A entries checked only as a list → **Addressed**, with three
  more gaps found by auditing every field the card reads.
- **Codex R3 (REQUEST_CHANGES)**: a ruling waited for the read in flight → **Addressed** in
  e1d1bdfe3, which porch's ceiling left un-re-reviewed; listed in the PR.
- **Claude R1–R3 (APPROVE each)**: reading computed once per tree, folded builders out of figures,
  disk rule, silent cloud states, `stop()` aborting reads, "codex not known" → **Addressed**;
  asking wording → **Addressed** by the architect's ruling; `/api/site` shape check →
  **Addressed** in phase 8; a workspace matched by name not opened → **N/A**: R8c opens ancestors
  only, looked at in the phase 9 screenshots.

### Phase 6 (Rounds 1–2)

- **Codex R1 (REQUEST_CHANGES)**: a stopped workspace's unsent drafts became invisible →
  **Addressed**: held, with the new reason.
- **Claude R1 (APPROVE)**: counts rebuilt every read, anchor counting occurrences, initial
  expansion fixed too early, item problems untested → **Addressed**; stopped rows without icons
  → **N/A** here, put to the architect in the PR.
- **Codex R2 (COMMENT)**: only the stopped-row icons → **N/A**, as above.
- **Claude R2 (APPROVE)**: `IDE_NOT_KNOWN_YET` placement, unpruned slot callbacks, stale
  `filePath` in a patch, untested boundaries → **Addressed** (23e097b02, not re-reviewed);
  hosts and document callbacks living for the page's life → **Rebutted**: bounded by workspaces
  seen, like the draft store.

### Phase 7 (Round 1)

- **Codex**: APPROVE, no concerns.
- **Claude (APPROVE)**: `Content-Encoding: gzip` on `/pane/*` for the cloud proxy, synchronous
  first gzip, 404 → 500 for an unreadable file → **N/A**: named in the PR body.

### Phase 8 (Rounds 1–2)

- **Codex R1 (REQUEST_CHANGES)**: asynchronous React render failures never reached the hatch →
  **Addressed**: `onUncaughtError` → `host.showFallback`.
- **Claude R1 (APPROVE)**: a replaced view kept polling → **Addressed** (`site.unmount()`);
  stale comment → **Addressed**; `dashboard-bugs` row lookup → **Addressed**; IDE availability
  source → **N/A**, the phase 6 deviation.
- **Round 2**: Codex APPROVE. Claude (APPROVE): the hatch dropped focus every poll →
  **Addressed** in phase 9; event-handler errors do not reach the hatch → **N/A**, named in the PR;
  dashboard-e2e dispatch → **Addressed** (run 47042579420).

### Phase 9 (Rounds 1–2)

- **Codex R1 (REQUEST_CHANGES)**: the Windows rerun had not finished → **Addressed**: it failed,
  two fixture fixes, third run green.
- **Claude R1 (COMMENT)**: `testing-guide.md`'s Launch example, "leaves Recent" in six docs, Peers'
  place → **Addressed** (two more places found); the stopped count on a real Tower →
  **Addressed**; R11 → **N/A**, open with the architect.
- **Round 2**: both APPROVE. Claude's nits (no working builder in the screenshots, `arch.md:2117`)
  → **Addressed** (dff44e45e).

### PR review (Round 1)

- **Codex (REQUEST_CHANGES)**: stopped rows without icons against R9 → **Addressed** by the
  architect's ruling (R9 amended to running workspaces, R7 and R9 say a stopped row is name, chips
  and Start, citing the issue's "a row with its name and one Start button"; no code change); R11 open
  → **Addressed**: the hand check passed with the architect's go-ahead; branch 28 behind `main` and CI
  unfinished → **Addressed**: `main` merged (clean), checks rerun on the new head; a blank line at a
  test file's end → **Addressed**.
- **Claude (APPROVE)**: `<picture><source srcset>` bypasses the image route → **Addressed**, as the
  whole class (sources, media, track, table background, SVG image, image input, fetching inline
  styles), one test per kind, each failing without the fix; decision row keys counting ruled
  duplicates → **Rebutted**: duplicate-id items are read-only problem cards, and no positional key is
  stable under every edit; expansion entries never pruned → **Rebutted**: pruning would forget a
  stopped workspace's choices, entries are tiny and a refused write is handled; merge gating → as
  Codex's; an empty diff file in its lane → **N/A**, noted (Codex's lane read the branch).

### PR review (Round 2)

- **Codex (REQUEST_CHANGES)**: an http(s) `<img>` loads directly, against R19a's letter →
  **Addressed** by the architect's ruling: R19a amended (workspace paths only through the route; an
  http(s) `<img>` as the Decisions tab loads it, #1938; the tradeoff stated: fetched on the local
  page, refused by the cloud's `img-src 'self'`, authored by the person's own agent); no host flag.
  Checks not on the head → **Addressed**: re-dispatched on the new head.
- **Claude (REQUEST_CHANGES)**: `<style>` elements survive the renderer and the round-1 strip list →
  **Addressed**, and the approach changed by the architect's ruling: a second DOMPurify pass with an
  allow list of what markdown writes replaces the strip lists (an inventory of this workspace's
  Decisions file, the fixtures and the protocol doc was agreed line by line before anything was
  cut). The same audit found SVG `url()` attributes naming other files; SVG is outside the list.
  `leaks()` blind to text → **Addressed**: it walks text too.

### PR review (Round 3)

- **Codex (REQUEST_CHANGES)**: Windows and dashboard-e2e not green on the head → **Addressed**: the
  Windows failure was `main`'s pre-review lists test on CRLF (PR #2058), fixed here by the architect's
  ruling; both workflows green on 6a54a845b. Stale figures in the review → **Addressed** (this
  document).
- **Claude (COMMENT)**: `class` allowed on any element, so an item could take a page class such as
  the dashboard's fixed confirm-dialog backdrop → **Addressed**: only `language-*` on `<code>` is
  kept, tested; presentational raw tags outside the list lose formatting → **Rebutted**: unused
  today, the list is what markdown writes, noted under R19a; CI on the head → as Codex's; commit
  format and freshness unverifiable from its lane → **N/A**, checked here (every code commit carries
  `[Spec 2045]`; `main` merged, none behind).

## Lessons Learned

### What Went Well

- **Questions early.** Six design questions went to the architect in the first hour of the spec,
  and the owner's "what's a gate?" was absorbed before planning. Every later ruling (R13's loopback
  check, the asking wording, the hatch, hashed pane files, the cloud's image policy) came in a
  message, not a rewrite.
- **Sharing instead of copying.** The Site list rules through the Decisions tab's own card, store
  and route, and the agents read runs the overview's own discovery and live-agent code. The
  dashboard, the sidebar and this page cannot disagree about a builder's state, and a ruling made
  here cannot differ from one made in the tab.
- **Measuring before choosing.** The bundle's cost (React Aria, markdown-it with DOMPurify,
  Lucide) was measured in planning, put to the architect, and landed at the estimate.
- **Pure model modules.** Phase 5's model is plain functions with one test file each; phase 6's
  components had little logic left to get wrong.

### Challenges Encountered

- **Validation one field at a time.** Phase 5 spent two of its three iterations on the same class
  of gap in the report-shape checks, and its third fix landed un-re-reviewed at porch's ceiling.
- **React's failure paths.** A page's try/catch around `mount`/`update` sees no render failure;
  Codex caught that the hatch would never show for one. `onUncaughtError` closed it; event-handler
  errors remain outside it, by design.
- **Windows fixtures.** Three runs to green, two fixture causes (a fake keyed by raw path; an 8.3
  temp folder), both causes already in lessons-learned; the first Windows run came only in phase 9.
- **Worktree e2e limits.** `tower-integration` and `dashboard-bugs` refuse a `.builders/` path;
  they were proven through `dashboard-e2e.yml` on the pushed branch.

### What Would Be Done Differently

- Dispatch the Windows workflow at the first phase that seeds workspaces (phases 2 and 3), as
  lessons-learned already says.
- Wait for both consultation lanes to return before changing the tree.
- Take the screenshots at the end of phase 6, not phase 9: the wrapped-row alignment was visible
  in the first picture and invisible to every assertion.

### Methodology Improvements

- Porch's checks here run `packages/codev` only. A phase that touches `apps/web` or
  `packages/workspace-views` must run those suites itself; a duplicated constant in phase 5 went
  unseen until phase 6. A porch check per touched package would catch it.
- A force-advance at the iteration ceiling could record the un-re-reviewed commit itself, rather
  than relying on the builder to carry it to the PR.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`'s landing-page paragraph (Site and Machine,
  `codevSiteManagerPane.site` and its host contract, the escape hatch, the two reads, the parse
  cache, hashed and gzipped pane files, the `overview-changed` rule), its routes paragraph (R12
  fields, the two reads) and route table (`/api/site/agents`, `/api/site/decisions`), and Peers'
  place on the Machine tab — written in phase 9 (4798e9a9a, 0137cf116, dff44e45e).
- Hot: no change. `arch-critical.md` is at its 10-fact cap, and nothing here changes behaviour
  across subsystems; the landing page's structure is subsystem detail.

## Lessons Learned Updates

- Routed: cold — Architecture — a page's try/catch around a React mount sees no render failure;
  use the root's `onUncaughtError` to tell the host; event-handler errors reach neither.
- Routed: cold — Testing — porch's checks run `packages/codev` only; run `apps/web` and
  `workspace-views` suites yourself.
- Routed: cold — Testing — Playwright's `page.route` glob sees the query string; a `?v=` URL needs
  a regex.
- Routed: cold — UI/UX — look at every width's screenshot; a wrapped row's alignment failed no
  assertion.
- Routed: cold — 3-Way Reviews — audit every field a consumer reads when a validator gap is found;
  wait for every lane before editing the tree.
- Routed: cold — Security — sanitize untrusted markup with an allow list of what its source
  format writes, not a strip list; two review rounds each found a hole in the strip list.
- Hot: no change. The hot tier's "verify the real user path" lesson already covers the screenshot
  one; the rest are narrow.

## Flaky Tests

All pre-existing, unrelated to this change, left running; the architect was told of each.

- `tunnel-edge-cases.test.ts`, "handles 10 rapid connect/disconnect cycles without resource
  leaks": Node's `ERR_INTERNAL_ASSERTION` in `ClientHttp2Session.destroy`, from
  `MockTunnelServer.stop`, reported as an unhandled error with every test passing; failed porch's
  tests check once (phase 5).
- `bugfix-2021-codex-isolation.test.ts`, "runs the bundled CLI through its launcher": 5 s timeout
  under the full unit suite; passed on rerun (phase 1).
- `spec-2041-workspace-remove.test.ts`, "in a submodule" and "git stash list failing counts as
  unsaved, and removal is refused without --force": 5 s timeouts with the machine's load near 28;
  the file passes 53/53 alone (phase 8).

## Follow-up Items

- **Codev Cloud** (not this repository): add `blob:` to `img-src` so decision images load through
  the proxy; confirm the proxy passes `/pane/*`'s `Content-Encoding: gzip` body without
  compressing it again.
