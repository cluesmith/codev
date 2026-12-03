# aspir-2045 — the Tower page's right panel as a Site view

Issue #2045. ASPIR, strict. Builds on Spec 2041 (#2042, #2043).

## Specify — 2 Dec 2026

- Read the architect's mockups (`tmp/site-panel/` in the main checkout, not in the repo) and the
  2041 prior art: `tower.html`, the pane bundle, `/api/site`, the overview, the SDK attention
  helpers, the VS Code Agents tree, the Decisions view.
- Six design questions went to the architect early; all answered the same hour.
- **The design changed mid-spec.** The owner, seeing the first design: "can we do everything
  through decisions? What's a gate?" The top list is now **decisions only**: every unruled item
  under `## Open` of every running workspace's Decisions file, ruled in place through the
  Decisions tab's own components and route. Gates are a neutral chip on the builder row; the
  diamond means only "Asking" (needs-input); a dead agent is the dash, "Exited".
- The architect added two report fields for the cloud's page: per workspace `decisionsFile`,
  `openDecisions`, `decisionsReason`; per builder agent `spawnedByArchitect`, in `SiteStatus`
  (`/api/site`, `afx site --json`).
- Accepted by the architect: two light reads beside `/api/site` (agents; decisions cached by
  mtime, polled every 2 s only while the Site tab is visible, since Tower has no change signal for
  the file); the ruling form is the tab's (word, comment, Submit), not one-click buttons; Peers
  moves to the Machine tab; PR chip without checks (no cache holds them); the toast-per-event bug
  on the landing page fixed in place; `?tab=decisions&item=<id>` added to the dashboard.
- Found while reading: the landing page toasts every `overview-changed` broadcast, i.e. every
  agent state change. Fixed in this project (R15).

## Plan (2 Dec)

- Spec review (codex, claude): both REQUEST_CHANGES, every point taken (failure states R13a, workspace-scoped
  decision identity, held drafts at the top of the list, complete ordering, malformed-file lines, icons on
  rows with no terminal, cache re-parse for date-less stamps, full `## Open` served for reconciliation,
  activity time = now while working, R10 anchor/timing, Spec 2041 amended by name, R19a inert content).
- Architect accepted both calls made after review and added: the stopped group's own line counts
  stopped workspaces with open decisions.
- Measured before planning: pane bundle 191,826 B gzip today; React Aria Tree ≈ 48 KB gzip; markdown-it +
  DOMPurify (the shared Decisions card's renderer) ≈ 63 KB gzip; Lucide ≈ 2 KB. Expect ≈ 320 KB gzip.
- Found while planning: Tower serves `blocked` ahead of the agent's own activity, so a gated builder's
  state is read from the raw facts on the same row (new SDK helper). The pane bundle may add only one
  global (2041 test), so the Site view hangs off `codevSiteManagerPane.site`. Without the pane script the
  Site tab cannot render (R19 puts it in the bundle); Machine still works.
- Tower's `/ide/` forwarding has no folder allow-list, so a builder worktree as IDE folder (R11) is
  expected to work; the real workbench check needs the architect's go-ahead.
- Plan review (codex, claude): both REQUEST_CHANGES, all taken (see 2045-plan-iter1-rebuttals.md). Architect
  rulings during review: bundle cost accepted; an escape hatch in tower.html itself (running workspaces
  linked, stopped with Start) when the bundle is missing or fails (R19b); pane files under ?v=<hash>
  answered immutable, gzip once per version with Vary, NO 304 and NO 204 anywhere (the cloud proxy cannot
  pass them) (R19c); decision images under the cloud's img-src without blob: are the cloud's fix, here the
  card's existing "Image not loaded" note stands in and a stand-in test records it. Plan now 9 phases.

## Implement

- phase_1 (contracts, SDK helpers): done. Deviations from the plan's sketch, both deliberate:
  `isSiteFinishedBuilder` takes an object and checks `protocolPhase` too (display `phase` prefers the
  plan-phase id, so it would never read `verified`); `siteActivityState` returns a reading object
  carrying `needsInput` (rows need "wants permission: …"). Every gated state is aged from
  `activityAt`, else the gate's `since` (codex/claude review). `SiteDecisionsWorkspace` gained
  `filePath` so an unreadable file still names its path. For phase 4: the site read omits
  `ruledMarkdown`, so `useRulingState`/`DecisionCard`/`reconcile` must be typed on
  `Pick<DecisionsDocument, 'path'|'version'|'items'|'problems'>`, not the full document.
- Flaky (pre-existing, reported): `bugfix-2021-codex-isolation` › "runs the bundled CLI through its
  launcher" timed out at 5 s under the full unit suite; passed on re-run.
- phase_2 (decisions read, parse cache, R12 fields): `DecisionsParseCache` keyed on canonical path,
  display path, `mtimeNs`, size and inode (inode dropped when 0); a hit is a path resolution plus a
  `stat`, no read and no parse; a file with a time-only stamp is parsed on every read. One cache per
  Tower, shared by `GET /api/site/decisions` (running workspaces) and `/api/site`'s R12 fields (every
  known workspace); entries are kept for known workspaces only, so the two reads do not evict each
  other. Choice made: R12's `decisionsReason` is set for "no file" too ("there is no Decisions file
  at …"), since the spec's rule is "why either is null" and `openDecisions` is null then; `afx site`
  prints nothing for a workspace with no file. Budget, 50 known / 15 running, median of 5 warm reads:
  `/api/site/decisions` 0.6 ms, `/api/site` with R12 1.7 ms (ceiling asserted: 1 s); cold (first read
  after a Tower restart, every file parsed): 21 ms and 18 ms. Review (codex, claude): both APPROVE;
  claude's sturdiness notes fixed in place (no-mutation note on the shared cached document, a
  null-safe ENOENT check, a decisions source answering for the wrong number of workspaces now
  fails both reads loudly, cold figures recorded). Carried the
  phase-1 notes: the `filePath` = `open.path` invariant is stated and asserted; `siteActivityState`'s
  JSDoc moved onto the function.
- phase_3 (agents read, R12 owner field): `GET /api/site/agents` answers `SiteAgentsReport`. It runs the
  overview's own code: `listWorkspaceBuilders` (the builders-table read, discovery filtered to the live
  role ids, and the issue-id/spawner enrichment, extracted from `buildOverview`) and `live-agents.ts`
  (`liveBuilderRoleIds`, `liveArchitects` and `applyLiveAgentFacts`: last output, served state, live
  architects, moved verbatim out of `tower-routes.ts`; `/api/overview` and `/api/state` now call the same
  module). Titles and draft flags come from `OverviewCache.peekForgeFacts`, which reads both cache modes,
  never dispatches, and serves a held list whatever its age (the overview's reads refresh it; a failed
  refresh replaces it with nothing, which reads "not known"). The #2036 sharing logic moved into
  `shared-builds.ts` (`SharedBuilds<T>`), used by the overview cache and the agents read alike; Tower's
  broadcast hook is renamed `dropSharedBuilds()` and drops both (arch.md's mention updated). The IDE's
  availability is per request (`ideAvailabilityWithReason`, beside the unchanged boolean), outside the
  shared build. Choices: `discoverBuilders` gained `ifUnreadable: 'empty' | 'throw'` so an unreadable
  `.builders/` becomes that workspace's `error` in the site read while the overview still lists none;
  architect tab ids follow the dashboard's rule (first listed `architect`, the rest `architect:<name>`);
  builder `id` is the worktree's name, `tabId` its registry key while its PTY session is live, else null.
  `OverviewBuilder.pr` is now set on every discovered builder (null without one). Budget, 50 known / 15
  running with 4 builders and 2 architects each: agents build warm 6.1 ms (median of 5, unshared), cold
  7.2 ms; `/api/site` with the owner field (real builders-table reads) warm 1.7 ms; no process, no
  connect, no fetch, no forge call. The #2036 e2e (one test Tower, port 14936, temp HOME) passes with
  the renamed hook. Note: the budget injects terminals, so it does not include rehydration
  (`getRehydratedTerminalsEntry`), which `getInstances` also runs per workspace on the same request.
- phase_3 review (codex REQUEST_CHANGES, claude APPROVE). Codex: through Codev Cloud the report's IDE
  check is a loopback connect, against R13's "no network call". The architect's ruling (3 Dec): R13
  meant no call off this machine; one loopback check of the IDE's port is allowed for tunneled requests
  only, its answer held about 10 s so a dead port costs its 1 s timeout at most once per period. Done:
  spec R13 and the plan amended; `HeldPortCheck` + `siteIdeAvailability` (the route's IDE field);
  `/api/status` keeps its unheld check. Tests: the held check's rules, and the full tunneled report
  path over a real socket (twenty reports, one connect). Claude's notes taken: an unreadable
  `.builders/` no longer hides the live architects; the architect tab id's doc states the dashboard's
  rule.
- phase_3 iteration 2: codex APPROVE, claude APPROVE. Claude's nits fixed in place (the route tests'
  overview mock now carries what site-status.ts imports; `HeldPortCheck` guards both settle paths).
  For phase 5: `SiteAgentsWorkspace.path` is `getInstances`' spelling, as `/api/status` hands the page,
  while the reads key by `workspaceKey`; build dashboard targets from `path` consistently (Windows).
- phase_4 (shared Decisions pieces, R10 deep link, createDecisionsHost): `DecisionsView.tsx` split into
  `components/decisions/` (`DecisionCard`, `DecisionsMarkdown`, `HeldDrafts`, `rulingState` with
  `useRulingState`, `HostContext` with `DecisionsHostProvider`), all exported; a line-by-line check against
  the old file shows only intended changes. Choices: the link/image click handler moved from the view's
  root onto `DecisionsMarkdown`'s root, so a card shown outside the view still routes links through its
  host (only markdown holds links or images, so the tab behaves the same); `useRulingState(doc,
  fileMissing, host, onDocument)` takes a fourth argument for the document a ruling returns (the tab
  applies it; the Site list will re-read); the store is typed on `Pick<DecisionsDocument,'items'>`, so
  the Site read's open section fits; `HeldDrafts` takes `scope` (shown as "codev ›" and in its accessible
  names). Anchor: `decisionCardDomId(id, scope?)` = `decisions-item:[<scope>:]<id>`, each part
  URI-encoded; only the first card of a repeated id carries it, an id-less card none; anchored cards
  have `tabIndex=-1`, with a `:focus-visible` ring. `focusItem` acts once per target, only while the
  view is shown and a document is there. `?tab=decisions&item=` also removes `item` from the URL.
  `createDecisionsHost(base, authHeaders)` refuses a base without a trailing `/`; the dashboard's host is
  that function at `./`. Tooltip wording changed as approved. All pre-existing Decisions tests pass
  unedited (the image tooltip had no assertion).
- Environment note (not this change): on Node 26 the apps/web suite shows 96 failures in 11 terminal,
  keyboard and Work-view files: Node's own `localStorage` global (unavailable without
  `--localstorage-file`) hides jsdom's. With `NODE_OPTIONS=--no-experimental-webstorage` the whole
  suite passes (534 passed, 1 skipped). Porch's checks run packages/codev, so they are unaffected.
- phase_4 review (codex APPROVE, claude COMMENT). Claude's four points taken in place: the markdown
  theme and image clamp were keyed on `.decisions-view`, so a card outside the view would get neither;
  now keyed on the markdown's own wrapper `.decisions-markdown`. A scoped card's held-draft pointer says
  "at the top of the Decisions list" (the tab's wording is unchanged). The repeated-id anchoring rule
  is the exported `decisionCardKeys(items)`, which the view uses, for phase 6. A deep-linked card is
  marked `data-linked` and ringed until focus leaves it, since a browser does not reliably count a
  script's focus as `:focus-visible`.
- phase_5 (the Site view's model and reads): pure modules under `apps/web/src/site/`, no React:
  `siteOrder`, `siteTree`, `siteExpansion`, `siteFilter`, `decisionsList`, `machineLine`, `targets`,
  `siteReads` (fetch, timers, clock and page visibility injected) and `ageClock`; one test file each under
  `apps/web/__tests__/site/`, with shared fixtures. Choices made where the spec is silent:
  - Row keys are a kind plus their parts as JSON (`ws:["/path"]`, `arch:["/path","main"]`,
    `fold:[…]`), so no path or name can collide. Remembered kinds: workspace, architect, fold, stopped
    group (the spec's list plus architect rows, which a tree can also close). Junk JSON, keys of no known
    shape and non-booleans are dropped on read; storage that refuses to read or write keeps choices for
    the page.
  - "no architect" sorts last among architect rows; a recorded owner that is not running sorts by name.
    Builders: asking, gate, working, idle, then exited. Stopped workspaces (no order in the spec): open
    decisions first, then most recently used, then name. The workspace summary counts all live builders,
    finished ones included.
  - An asking agent is worded by `describeNeedsInput` ("at a permission prompt: Bash npm run …"), as the
    spec says, not the mockup's "wants permission:".
  - Decisions: a file-level problem note carries the problem code; phase 6 renders the tab's own words.
    Chip counts: the decisions read for running workspaces, `/api/site`'s R12 count for the rest (and
    before the first decisions read).
  - Machine line: GiB units; a low disk names the lowest low volume, and its tooltip counts the others;
    "Harnesses not checked" when no harness has been checked (a test Tower); an installed harness whose
    login is not checked reads "<name> sign-in not known", muted; Codev Cloud `auth_failed` reads "Codev
    Cloud disconnected: auth failed"; `connecting` is no warning.
  - Reads: a nudge after a quiet second reads at once; nudges within the second read once at its trailing
    edge (fifty nudges in a second: two reads); 15 s backstop; each read fails after 10 s without an answer.
    Decisions every 2 s while the Site tab is shown and the page visible, at once when either returns,
    and at once after a ruling, dropping an answer that started before it. "Unreachable" is said once:
    the latest read of either kind reached nothing; any answer, even an error, clears it.
  - IDE targets are the folder handed to the page's own `openIde` (cookie mint and URI form stay there).
- phase_5 review (codex REQUEST_CHANGES, claude APPROVE). Codex: the reads checked only the outer shape,
  so a bad nested entry (`architects: [null]`) would throw inside the models; now `reportShapes.ts`
  checks every field the models read, and a bad entry is a malformed read (last good data kept).
  "No harness installed" removed: R1 leaves out every harness not installed. Claude's notes taken in
  place: each agent's reading computed once per tree; folded (finished) builders no longer count toward
  a workspace's asking, working or activity (no "1 asking" chip with nothing to see); the 10 GB disk rule
  no longer needs the volume's size; the cloud states that stay silent (`error`, `deregistered`) are
  named and tested; `stop()` aborts reads in flight. Told the architect that asking rows use
  `describeNeedsInput`'s words (R8), not the mockup's "wants permission:". His ruling (3 Dec): keep the
  helper's words (one wording across page, dashboard and VS Code; it names the tool); the spec's R6
  example and the Desired State block now read "Asking · at a permission prompt: Bash npm run
  deploy:preview · 4 min".
  For phase 6: R13a's once-only "unreachable" needs the event stream down as well as a failed read. The
  reads module sees only the reads, so the view combines its `unreachable` with the page's stream state.
- Flaky (pre-existing, reported): `tunnel-edge-cases.test.ts` > "handles 10 rapid connect/disconnect cycles
  without resource leaks": Node's `ERR_INTERNAL_ASSERTION` in `ClientHttp2Session.destroy`, from
  `MockTunnelServer.stop`, as an unhandled error with every test passing. It failed porch's tests check
  once on phase 5's rebuttal run; this phase touches only apps/web.
- phase_5 iteration 2 (codex REQUEST_CHANGES, claude APPROVE). Codex: an item's `qa` entries were checked only
  as a list, while the shared card reads each entry's kind, time, markdown, name and answered flag; now each
  entry is checked as the `DecisionQaEntry` union, and also a stamp's `timeOnly` / `unconvertedReason` and
  each item problem's kind. For phase 6 (claude's notes): grow `reportShapes` if the view reads more fields
  (`protocol`, `progress`); export the Decisions tab's file-problem words from workspace-views rather than
  restating them; `openDecisionCounts` gives 0 for a running workspace whose file cannot be read (its note
  says why).
- phase_5 iteration 3 (codex REQUEST_CHANGES, claude APPROVE). Codex: after a ruling, `decisionsChanged()` waited
  for the decisions read already on its way (up to its 10 s timeout if it hung) before reading afresh; now it
  aborts that read and starts the new one at once, never two open together. Agents reads keep their
  coalescing: aborting on a nudge would undo the one-per-second limit. Claude: a harness not checked yet beside
  checked ones now reads "codex not known" (R1's general rule) rather than vanishing. For phases 8 and 9
  (claude's notes): `/api/site` (the machine line's `SiteStatus`) has no shape check, so a malformed answer
  would blank the tab rather than one figure: guard it when the page wires the line in; a workspace matched by
  its name is not opened by the filter (R8c opens only the ancestors of a match): look at it by eye in the
  phase 9 screenshots.
- phase_5 closed by porch's force-advance at its 3-iteration ceiling (80aef638f); e1d1bdfe3 (a ruling aborts
  the decisions read in flight and re-reads at once) was not re-reviewed by codex. Architect's order (3 Dec):
  list e1d1bdfe3 in the PR body under "not re-reviewed at its phase", so the PR-level review and he look at it.
- phase_6 (the Site view in the pane bundle). React Aria Components 1.23.0 and lucide-react 1.86.0 pinned
  exactly; Lucide imported icon by icon. Bundle, built by `vite.pane.config.ts`: JS 711,783 → 1,065,093
  bytes raw, 191,826 → 316,696 gzip (-6), +125 KB gzip, at the plan's estimate (about +115–130 KB, to about
  320 KB); CSS 7,605 → 51,517 raw, 2,680 → 9,574 gzip (workspace-views/styles.css and the canvas theme come
  in whole). Still one script and one stylesheet; no eval, no Function constructor, no data: font, no other
  host. Choices:
  - IDE availability comes from the agents read (`ide` in `/api/site/agents`), not from `update()`: one
    source, read on the same cadence as the rows it sits on. `site.nudge()` takes no argument.
  - The Decisions card keeps one `useRulingState` per workspace (drafts, held drafts, the ruling in flight)
    while rows from different workspaces interleave by age: one component per workspace holds the store
    and renders its cards into the rows through portals. A workspace's store lives for the page's life, so
    a stopped workspace's held drafts stay until discarded.
  - Rows the person sees open stay open across live updates (R8d): what is open on screen is carried into
    the next tree unless the person closed it. Only rows with rows under them are passed as open, so Left
    on an architect with no builders moves to its workspace.
  - Each section (machine line, Decisions, Workspaces) has its own error boundary: one that cannot be
    drawn says so in a line and the others stay.
  - The Decisions tab's file-problem words are exported from workspace-views
    (`DECISIONS_FILE_PROBLEM_TEXT`) rather than restated. `artifact-canvas/default-theme.css` is imported
    so item bodies render as on the dashboard; its tokens are mapped onto the site palette.
  - Component files are `MachineLineView.tsx` and `SiteTreeView.tsx`: `MachineLine.tsx` / `SiteTree.tsx`
    differ from phase 5's `machineLine.ts` / `siteTree.ts` only in case, which macOS treats as one file.
  - Tests: the contrast test (R20) reads the palette from `site.css`; the card uses the accent as text
    (an item's id), so it is held as text too. The bundle test builds the pane in memory and checks each
    selector of its stylesheet against the classes tower.html uses (a selector is safe only if it requires
    a class the page never uses), the page's class rules the other way, and keyframe names. It runs in the
    node environment (esbuild refuses jsdom), so the shared test setup now skips its window stubs when
    there is no window.
  - Fixed in place: phase 5's `siteReads.ts` defined its own `DECISIONS_POLL_MS`, which workspace-views'
    one-copy test forbids outside the package (porch's checks run only packages/codev, so it went
    unseen). workspace-views now exports the constant and the reads take it from there.
- phase_6 review, iteration 1. Codex (REQUEST_CHANGES): a workspace that stopped and left the decisions
  read kept its unsent drafts as active drafts with no row to show them: invisible, with no Discard,
  against R3 (a draft whose item left the list is held). My "its drafts wait for it" was wrong. Now held:
  the ruling store's second argument says why there is no document when it is known to be gone
  (`'file-missing' | 'workspace-stopped'`, null otherwise), and a new held reason, reachable only from
  the Site list, reads "Its workspace is no longer running, so this draft was not sent." The two existing
  wordings ("the decisions file is gone", "no longer under ## Open") would be untrue here. The tab's
  behaviour is unchanged. An unreadable file still keeps drafts waiting (a passing read error should not
  hold someone's draft); its note line says why the items are gone.
- phase_6 review, iteration 1, Claude (APPROVE), notes taken in place:
  - The tree was rebuilt on every decisions read (every 2 s while shown): each read is a new object,
    so the counts changed identity. The counts are now kept while their content is the same.
  - A duplicated id whose first occurrence was ruled had no listed row carrying its anchor; the anchor
    is now the id's first listed row in its workspace.
  - The Decisions list's initial expansion is decided when the list first holds items, so a lone
    decision arriving on an empty list opens (R3); once decided, what the person opens or closes stands.
  - A test now shows an item with its own problem (a duplicated id) read-only in the Site list, worded
    as the tab words it.
  For the PR body (Claude's note 1): a stopped workspace's row has no Dashboard or IDE icon. R7 lists
  its row as name, chip and Start; R9 says every workspace row has the two icons. The rows follow R7
  (a stopped workspace has no dashboard to open, and R19b's hatch also links only running ones). The PR
  names this for the architect to rule on.
- phase_6 review, iteration 2: codex COMMENT (only the stopped-row icons, kept for the PR), Claude APPROVE.
  Claude's small notes taken in place after that approval, so not re-reviewed at their phase (list in the
  PR body beside e1d1bdfe3): `IDE_NOT_KNOWN_YET` moved to SiteParts (the tree no longer imports the
  Decisions panel); a row slot's ref callback is dropped when its row goes; a ruling's patch keeps
  `filePath` equal to `open.path`; a test drives the Decisions and tree error boundaries. Kept by design:
  the per-workspace hosts and document callbacks live for the page's life, like the workspace's draft
  store (bounded by the workspaces seen).
- phase_7 (R19c, pane files hashed, cached, gzipped). New `servers/pane-assets.ts`: `PaneAssets` holds each
  pane file's bytes, hash (SHA-256, 16 hex) and gzip, made once per version (mtime, size, inode; one
  `stat` a request), so a rebuilt pane is noticed without a Tower restart. The route answers `?v=<current
  hash>` immutable and anything else no-cache, gzips when Accept-Encoding allows (q-values honoured, `*`
  too), always `Vary: Accept-Encoding` (kept beside the front door's `Vary: Origin`), sets
  Content-Length, no ETag, never 304/204. The landing page's two quoted references (`"pane/<name>"`) are
  rewritten to carry `?v=`; the prose mention in tower.html is left alone. A missing file leaves its
  reference bare (404 as before); a file that exists but cannot be read leaves it bare too, is logged, and
  its route answers a plain 500 that does not print the path (the route is keyless). Before, any read
  error was a 404. Choice of shape: a module-level map of `PaneAssets` by pane directory in
  tower-routes, rather than a new `RouteContext` field every test context would have to carry.
  The two Playwright `page.route('**/pane/site-manager-pane.js')` globs in spec-2041-two-pane would no
  longer match the hashed URL (a glob sees the query); they are a regex now. Phase 9 adds both encodings
  through the prefix stand-in.
- phase_7 review, iteration 1: codex APPROVE, Claude APPROVE. Claude's non-blocking notes, kept for the PR
  body rather than changed: Tower now answers `Content-Encoding: gzip` on `/pane/*`, so Codev Cloud's proxy
  must pass that body as is and not compress it again (the stand-in copies headers verbatim, so only the real
  proxy can show it); an existing but unreadable pane file now answers 500 where it was 404. Left as they are:
  the first request after boot or a rebuild gzips synchronously (once per version, like the old route's
  `readFileSync`), and the landing page logs a WARN on each load while a pane file is unreadable.
- phase_8 (the page swap). tower.html: Home's markup, cards, Launch form, `/api/browse` autocomplete,
  Stop, Restart, copy path, New Shell and the summary line are gone, with their CSS and functions; kept
  `launchPath`, `openIde`, `ideTargetUrl`, `ideFolderUriPath`, and added `startWorkspace` (rejects with
  Tower's reason; the view's Start shows it beside the button, the hatch's Start goes through
  `launchPath` and toasts). The first tab is Site (a stored `home` reads as `site`); it mounts
  `codevSiteManagerPane.site` (also under `?pane=tabs`; not under `?pane=manager`, which never shows the
  tabs) and feeds it the `/api/site` reading with its time and error, Codev Cloud's status, the Peers
  panel's two warnings (`peerWarnings()`, shared with the panel's own notes), whether it is shown, and
  whether the event stream is up. Every event nudges it; `overview-changed` does only that (no toast, no
  notification, and no `/api/status` refresh either). `/api/site` is read while Site or Machine is shown
  and the page visible: at once on each show, then every 10 s; the narrow switch and the breakpoint
  (`matchMedia`) count as showing or hiding. Peers moved under Machine's figures.
- phase_8 hatch (R19b): `#site-hatch` in the Site panel, shown when the pane's global is missing, has
  no `site` (or `site` lacks mount, update or nudge), or mount, an update or a nudge throws; after it
  shows, the view is handed nothing more. It lists the running workspaces as links to their dashboards
  (new tab, no opener) and the stopped ones with Start, from `/api/status`, re-rendered on each poll.
- phase_8 carry-forward done: `/api/site`'s shape is checked in the bundle's input store
  (`reportShapes.isSiteStatus`, `siteInput.checkReading`): a reading that is not the contract becomes a
  failed read ("Tower's answer was not in the expected form") and the last good reading stays.
- phase_8 R16: the pane offers only Start (stopped, failed: "Start"; off: "Start for this session");
  starting, running and not ready offer nothing. `afx manager stop|restart` and the routes keep all three.
- phase_8 deviation, noted for the architect: the plan has the page pass the IDE's availability from
  `/api/status`; since phase 6 the view takes it from the agents read, so the page passes none (it keeps
  only `viaTunnel`, for `openIde`).
- phase_8 tests: template unit tests (new `spec-2045-tower-page.test.ts`, jsdom, the page's own functions
  on its own markup: the rename, no toast for `overview-changed`, every hatch guard, what the hatch lists,
  Peers' place, nothing of Home left); `spec-1658-dashboard-workspace-path` now checks the hatch's Start
  (the only inline handler left that takes a path); `bugfix-430` now checks no stop or restart on the
  page at all; `pir-1914` pin and `peer-panel-template` (Machine placement, `peerWarnings`) updated. The
  e2e suites that drove Home, the pane's Stop or the `/api/site` cadence moved to the tree (rows are
  named by their workspace; shared `siteTree`, `workspaceRow`, `expandRow`, `siteManagerAction`), the
  hatch, and the route for stop/restart. Parity's rows for the removed controls now check that they are
  gone and that `/api/stop`, `/api/launch`, `/api/browse` and the shell route still answer, and the
  stopped group's Start replaces Recent's. The Spec 0094 mobile checks of the cards' layout in
  `tower-integration` went with the cards (Phase 9 covers 360 px). Small fix in place: a doc comment in
  SiteParts.tsx sat above the wrong constant.
- phase_8 e2e, one suite at a time on throwaway Towers (stub Site Manager; `bash` architect; own
  agent-farm and socket folders; never 4100): spec-2041-pane 2/2, spec-2041-machine-tab 7/7 (the new
  cadence test included), spec-2041-two-pane 8/8 (the hatch with the script blocked and with a throwing
  view, a hatch link opening the dashboard, Machine working), spec-2041-parity 14/14 (controls gone,
  routes answer, locally and under the prefix stand-in), spec-2041-proxy-prefix 5/5, peers-panel 9/9,
  pir-1914-ide-link-cloud 3/3. spec-1313-held-count-indicator drives the workspace dashboard, not Home:
  unchanged. site-manager-off-tower, peers-isolation and peers-teardown hold no page selectors: unchanged.
- phase_8 e2e not runnable from a builder worktree: tower-integration and dashboard-bugs run through the
  default config, whose global setup activates the checkout it runs from; Tower refuses a `.builders/`
  path ("Refusing to activate a builder worktree"). Of tower-integration, the 4 tests that need no
  workspace pass; the 3 that do fail here (one of them, the proxied terminal socket, untouched by this
  phase). Carry-forward: once the branch is pushed, dispatch `dashboard-e2e.yml` on it (it has
  workflow_dispatch) and link the run in the PR.
- phase_8 bug found by the e2e and fixed in place: `mountSiteManagerPane()` handed the pane its first
  state unguarded (`pane.update(...)`), so a pane whose update throws aborted `mountPanes()` before the
  Site view was mounted. It now goes through `updateSiteManagerPane()`, as every later update does (a
  template unit test covers it). Also from the e2e: a stop or restart through the route reaches the pane
  on the page's next status poll (5 s), where the old buttons set it from Tower's answer at once; the
  tests wait for the poll.
- phase_8 review, iteration 1, codex REQUEST_CHANGES: a render failure that no section boundary
  catches reaches React's uncaught-error path after `site.mount`/`site.update` return, so the page's
  try/catch never saw it and the Site panel went blank instead of showing the hatch. Fixed: the view's
  root is created with `onUncaughtError`, which tells the page through a new host method,
  `showFallback(reason)` (required, at most once); the page passes `showSiteHatch`. Tests: the real
  pane API with a view that fails on its first render and after a later update, run outside `act()` as
  a browser runs it (`paneApiFallback.test.tsx`); the page's host wiring (template test). Contract
  change, named for the PR: the host is now `{openIde, startWorkspace, selectTab, showFallback}`.
- phase_8 review, iteration 1, Claude APPROVE; its notes taken in place: (1) a view replaced by the hatch
  kept its reads running behind it: the pane API gains `site.unmount()` (the view's reads stop with
  it), which `showSiteHatch` calls best effort when a view was mounted; after a failure React already
  took down, `unmount` does not touch the root (the page may be asking from within that report);
  (2) the same gap codex raised, fixed by `showFallback`; (3) a stale comment in siteManagerStore.ts
  (Start, Stop or Restart) now says Start; (5) dashboard-bugs' row lookup now filters to workspace
  rows, as the shared helper does. (4) the plan's "IDE availability from /api/status" is left as
  written and named in the review and PR as the phase 6 deviation; the dashboard-e2e dispatch stays a
  carry-forward for when the branch is pushed.
- phase_8 iteration 2, porch's tests check failed once: spec-2041-workspace-remove.test.ts, "in a
  submodule" and "git stash list failing counts as unsaved, and removal is refused without --force",
  both 5 s timeouts while the machine's load averaged ~28. The file passes 53/53 alone and this branch
  touches nothing it tests. Flaky under load; left running, named in the PR, architect told; check rerun.
- phase_8 iteration 2: codex APPROVE (no issues), Claude APPROVE. Claude's notes: (1) the hatch rewrites
  its list on every 5 s status poll, so a keyboard user's focus on a link or Start drops to <body>:
  carried into phase 9 as a fix (skip the re-render when nothing changed). (2) The hatch's edge, for the
  architect: React 19 routes render, effect and lifecycle failures to onUncaughtError (and so to the
  hatch), but an error thrown in an event handler goes to window only: the view stays on screen, usable,
  and that one action fails (console only). Judged right: the view still works. (3) `shown` may be sent
  twice at mount: harmless. (4) The dashboard-e2e dispatch for tower-integration and dashboard-bugs stays
  the PR's carry-forward.
- phase_9 carried fix (Claude's phase 8 iter2 note 1): the hatch rewrote its list on every 5 s status
  poll, so keyboard focus on one of its links or Start buttons dropped to `<body>`. It now keeps the
  markup it last wrote and leaves the list alone when a poll changes nothing (802b303e6; a template
  test focuses a link, re-renders with an equal answer, and finds the same element focused).
- phase_9 e2e: new `spec-2045-site-view.test.ts`, registered in `SITE_MANAGER_SUITE` (so the nightly
  `dashboard-e2e.yml` step for the Site Manager suites runs it). Real path, on three throwaway workspaces
  (two running with Decisions files whose `main-1` ids collide, one known and stopped): the list holds
  exactly the open items oldest first; a row expands to the shared card and rules through
  `POST …/api/decisions/rule` (the item leaves without a reload; the file holds exactly the inserted
  lines; the other workspace's `main-1` untouched); a refusal (Tower's own 409 `item-changed`, provoked by
  rewriting the request's fingerprint) shows on the card and keeps the draft across re-reads; an item
  ruled in the dashboard's tab holds the Site list's draft, named "in site-alpha", until Discard; Start on
  a stopped workspace moves it into the tree; with the pane's script blocked the hatch links a dashboard
  in another tab and its Start starts the stopped one; no Stop or Restart anywhere, and the pane offers
  Start only while the Site Manager is stopped. Fixed reports (`page.route` on the two reads) for the
  states a stub cannot produce: order and default expansion, every chip and state word, keyboard (Tab in
  from the filter, arrows, Left/Right, Home/End, Tab into a row with a visible outline), a live update
  working → asking → working (the row changes and reorders in place; expansion, the person's own open
  and closed rows, scroll position and the focused row kept), the filter (by id, by issue title, by
  architect, no match; clearing restores remembered expansion), every icon's target in a new tab locally
  and under the prefix stand-in (workspace, both architects' tabs, a not-running owner and "no
  architect" opening the workspace's dashboard, a builder's terminal and its worktree in the IDE, an
  exited builder, a Decisions row's `?tab=decisions&item=`), the disabled IDE icon with its reason, a
  refused Start ("Could not start it: Path does not exist …"), and 360 px (no sideways scroll on the
  document or the panel; every row's icons at its right edge and inside it; rows wrap). Under the
  stand-in: R19a (an item with `<script>`, `onerror` and `javascript:` links: nothing runs, no CSP
  violation), the image refused under `img-src 'self' data:` with the card's "Image not loaded" and the
  item still ruled (a comment names the cloud's proposed `blob:` change), and R19c over raw HTTP (hashed
  URL immutable for gzip, identity and no Accept-Encoding; gzip smaller and equal once inflated;
  Content-Length; conditional requests still 200; bare and stale URLs no-cache in both encodings).
- phase_9 docs, both trees: the Site Manager's role (the landing page's Site view, its footer and only
  Start; restarting a workspace is stop then start; its own stop and restart are `afx manager`);
  `afx site`'s new fields and `decisions: N open` line, the two reads, and the IDE section (the Site
  view's IDE icons replace the cards' IDE row) in both `agent-farm.md`; the afx skill's `afx site` in all
  four copies; arch.md's landing-page paragraph (Site and Machine, `codevSiteManagerPane.site`, the
  hatch, the two reads, the parse cache, hashed and gzipped pane files, the toast rule) and its route
  table (`/api/site`, `/api/site/agents`, `/api/site/decisions`, `/pane/:name`). Release notes and the
  project list describe the old cards as history and stay as written.
- phase_9 found by eye in the screenshots (not by any test): rows centred their parts vertically, so
  when a row wrapped (a long title, or at 700 and 360 px) the chevron, glyph and icons sat at the
  middle of the block, away from the line they belong to, and a Decisions row could strand its age
  alone on a line under its recommendation. Rows now sit their parts at the top, each lowered to meet
  the centre of the first line and of the icons (`--site-icon-height`, `--site-line-offset`), and a
  Decisions row keeps its recommendation and age together at its right (`.codev-site-decision__meta`).
  Screenshots at 1440, 1024, 700 and 360 px, and two filtered views, are in a local folder outside the
  repo; the PR describes them and attaches none.
- phase_9 Windows workflow, first run (47042575671, on 4798e9a9a): Unit tests failed, two files, both
  in this project's tests. `skill-refresh`: the afx skill's new version was not in the shipped skill
  history (`generate-skill-hashes`, f3146b2a4; macOS caught it too). `site-agents`: 10 of 15, because
  the test's terminals fake keyed by the raw temp path (`RUNNER~1`) and the read asks under
  `workspaceKey()`, which expands it; Tower's own map uses `workspaceKey()` on both sides, so the
  product was right (1f84a0aa0). Re-dispatched on the fixed head: 47044722733. dashboard-e2e
  (47042579420, tower-integration and dashboard-bugs, which a worktree cannot run): green.
- phase_9 Windows, second and third runs: 47044722733 (on 1f84a0aa0) still had `site-agents` 4 of 15,
  for a second reason in the same fixture: its temp folder kept the 8.3 short name, so the worktree
  paths it wrote into the builders table did not match the read's long-name listing (owners null).
  The test now creates its folder with `normalizeWorkspacePath()`, as the repo's other Windows-run
  tests do (47981d7ab). 47046346597 (on 47981d7ab): green, every job.
- phase_9 iter1 reviews: Codex REQUEST_CHANGES only for the then-unfinished Windows run (now green);
  Claude COMMENT with three stale docs (testing-guide's Launch example on port 4100, "leaves Recent"
  in six docs plus `afx workspace remove`'s own dry-run output, Peers' place) and a nit on the real
  Tower's stopped count: all taken (0137cf116). R11's real-workbench check stays open for the PR,
  done only with the architect's go-ahead.

## Review (3 Dec)

- Context refreshed at the review boundary; resumed from the state file. Review written at
  `codev/reviews/2045-tower-page-redesign-the-right-.md`: every R accounted for, with R11's real
  workbench check open (architect's go-ahead) and the stopped-row icons (R7 vs R9) put to the
  architect. Five cold lessons added (React's uncaught-error path, porch's checks covering
  `packages/codev` only, Playwright route globs and query strings, screenshots by eye, validator
  audits and waiting for every lane); no hot-tier change, both hot files are at their caps.
- The PR carries the sizes, the contract change, the not-re-reviewed commits (e1d1bdfe3,
  23e097b02), the deviations and the flaky tests. Windows and dashboard-e2e are re-dispatched on the
  PR head, since commits after the green runs touch CSS, docs, a dry-run string and an e2e fixture.
- PR review, round 1 (PR #2059): codex REQUEST_CHANGES, claude APPROVE.
  - The architect ruled (3 Dec):
    - Stopped rows stay name, chips and Start, citing the issue. Spec R7/R9 are amended; no code
      change.
    - R11 hand check approved within limits. It passed: the real workbench opened this worktree
      (`aspir-2045 — Codev`, Explorer listing it, sidebar Connected, Restricted Mode, no prompt and
      no errors). The Tower page was loaded with every request but its document, status and mint
      aborted, so no terminal socket reached the live Site Manager. `ide.available` was checked
      before minting, since the mint would start a stopped server.
  - Claude's `<picture>` finding was the tip of a class: DOMPurify's default keeps `<source>`
    src/srcset, video poster/src, audio/track src, table background, SVG image href, image inputs
    and inline `url()` styles. The shared `decisionsHtml` now drops them (the Decisions tab had the
    same gap), with one test per kind, all failing without the fix.
  - `main` merged clean (28 commits). packages/codev build plus 12,206 unit tests green on the
    merged tree; workspace-views and apps/web green.
- PR review, round 2: codex and claude both REQUEST_CHANGES.
  - Codex: an http(s) `<img>` loads directly. The architect ruled (a): R19a amended, as the Decisions
    tab loads it (#1938), tradeoff stated, no host flag.
  - Claude: `<style>` elements survive both sanitizer passes; my audit then also found SVG `url()`
    attributes. The architect ruled to stop extending a strip list: the card now runs a second
    DOMPurify pass with an allow list of what markdown writes.
  - Inventory before cutting, agreed line by line: this workspace's Decisions file (64 KB), every
    fixture and the protocol doc use only a, code, em, h1–h3, li, ol, p, pre, strong, ul and img.
    Added: tabindex, s, ol start, h3–h6. Table alignment translated to `align`. Cut: data-line,
    data-row, id.
  - `dompurify` declared in workspace-views (same 3.4.8, no bundle growth from it). One test per
    refused kind, plus unknown element/attribute and "everything markdown writes survives"; 28 fail
    without the pass.
  - workspace-views 259, apps/web 842, both typechecks and the build green. spec-2045-site-view 17
    passed on a test Tower (14103). Pane JS now 317,218 B gzip, CSS 9,674 B.
- PR review, round 3: codex REQUEST_CHANGES, but only for CI on the head and stale review figures;
  claude COMMENT.
  - Windows had failed on `main`'s new pre-review lists test (PR #2058) under CRLF. Per the
    architect it is fixed here, test only, in its own commit (9cb274745); 85/85 pass with every
    protocol .md converted to CRLF locally.
  - Class narrowed to `language-*` on `<code>` (6a54a845b), so an item cannot take a page class
    such as the confirm-dialog backdrop.
  - On 6a54a845b: Windows 47055145791 green, dashboard-e2e 47055149871 green, and every PR check
    green. Later commits are docs and porch status only.
