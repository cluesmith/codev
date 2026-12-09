# Specification: The Tower page's right panel as a Site view

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

Tower's landing page has the Site Manager on its left (Spec 2041). Its right side, the **Home**
tab, is still the page Tower had before: one card per workspace listing "IDE", "Overview", every
terminal and "New Shell", with Stop and Restart buttons, then "Recent workspaces" cards and a
"Launch New Workspace" form. It answers *what exists*. It does not answer what a programmer who
runs several workspaces opens the page for.

The owner asked for the right panel to be redesigned from that programmer's point of view, without
Stop and Restart, as a hierarchy of workspaces → architects → builders with a way to open each in
either of the two surfaces Codev offers; a library is welcome. On seeing the first design, which
listed porch gates and agents' questions beside decisions, he asked: "can we do everything through
decisions? What's a gate? Where did it come from?" So the list at the top holds **decisions only**.

What the programmer needs, in order:

1. **What is waiting on my word.** Open decisions, from every workspace, in one list.
2. **What is running and who owns it.** Workspace → architect → builder, each with its state and
   one line on what it is doing.
3. **A way into each of them**, in either surface, in one click.
4. **Whether the machine is fit**, as one quiet line that draws the eye only when something is wrong.

Everything else on today's Home tab goes.

Who is affected: everyone who opens Tower's page, locally or through Codev Cloud's `/t/<tower>/`
proxy; and every reader of `afx site --json` and `GET /api/site`, which gain the fields in R12.

## Current State

**The page.** `packages/codev/templates/tower.html` is a template with inline script. Its right
pane has two tabs registered through `registerSiteTab`: **Home** (static markup in the page) and
**Machine** (generated from `GET /api/site`). Home holds, top to bottom:

- a one-line machine summary (`renderSiteSummary`: load, memory available, lowest free disk) with a
  "Machine details" link;
- for each running workspace, a card (`renderInstance`): name and a Running badge, **Restart** and
  **Stop**, the full path with a copy button, then rows for *IDE* (`openIde`, when the IDE server is
  available), *Overview* (the workspace dashboard), each terminal (full-screen links), and *New Shell
  + Create*; and "Last active";
- "Recent Workspaces" (`renderRecentItem`): each stopped workspace with **Start**;
- the **Peers** panel (`renderPeers`, from `GET /api/peer/panel` every 30 s; shown only when this
  Tower is registered with Codev Cloud or remote messaging is on);
- "Launch New Workspace": a path field with autocomplete (`/api/browse`) and **Launch**.

The page polls `GET /api/status` every 5 s (workspaces, IDE availability, the Site Manager's
state), reads Codev Cloud's status for its header, and holds **one** event stream (`./api/events`).
Every event on that stream other than `connected` is shown as a toast and, where permitted, a
browser notification. That includes every `overview-changed` broadcast, which Tower sends on each
agent state change (Spec 1595, coalesced per workspace) and on held-mail changes: a page left open
pops a toast each time any agent starts or ends a turn. (A bug; fixed here, R15.)

**The Site Manager pane** (`apps/web/src/pane/`, a self-contained React bundle built by
`apps/web/vite.pane.config.ts` into `pane/site-manager-pane.js` and `.css`) shows the Site Manager's
state with **Stop** and **Restart** while it runs and **Start** while it does not.

**Site data.** `GET /api/site` (`SiteStatus`, `packages/types/src/site-status.ts`) reports load,
memory, disks by volume, each known workspace with its live agents (`SiteAgent`: kind, tab id,
name), the Codev version, the harnesses and the Site Manager. `afx site [--json]` prints it. It
reads the process table and `statfs`, so it is meant for a 10 s cadence, not an event-driven one.
It carries nothing about builders' protocol state, owners, agent states or decisions.

**Per-workspace facts** live in the workspace overview (`GET /workspace/<enc>/api/overview`,
`OverviewCache` in `servers/overview.ts`, enriched in `handleOverview`): builders discovered from
`.builders/` and `status.yaml` (phase, plan phases, gate and its time, PR history), their owner
(`spawnedByArchitect` from `global.db`), issue titles from the forge cache, served agent state
(`serveAgentState`) and `lastDataAt`; architects from `liveArchitects`. Building an overview can
wait on the forge (`cachedFetch` dispatches a fetch on a miss). The page cannot assemble a site
view from these without one call per workspace.

**Decisions.** Each workspace may keep a Decisions file (`dashboard.decisionsFile`, default
`codev/state/pending-decisions.md`). Tower parses it (`servers/decisions/parse.ts`) and serves it at
`GET /workspace/<enc>/api/decisions`; a ruling goes through `POST …/api/decisions/rule`, which
splices the word under the item and notifies the hub architect. The dashboard's Decisions tab is
`DecisionsView` in `packages/workspace-views`, which polls the file every 2 s while shown. Its item
card, ruling form and draft handling are internal to that component. The tab is reached by
`?tab=decisions`; nothing addresses one item.

**Agent states** (Spec 1595) are served per agent as `working`, `needs-input` (with what it asks),
`idle`, `blocked` (a pending porch gate) or `dead`, and classified by the SDK's
`agentAttentionState` / `architectAttentionState` (a stale `working` reads as `idle`), worded by
`describeNeedsInput`, aged by `formatAge` (`packages/sdk/src/builder-helpers.ts`).

## Desired State

The right pane keeps two tabs. **Home is renamed Site.** Machine gains the Peers panel (R14) and is
otherwise unchanged. The Site tab, top to bottom:

```
[ Site ] [ Machine ]
Load 5.6 of 18 CPUs · Memory 34 GB available · Disk 148 GB free · Codev 3.3.8 · Harnesses claude, codex signed in      Machine details

┌ Decisions  4 open ────────────────────────────── everything waiting on your word, oldest first ┐
│ ▾ codev › main-96      Merge PR #2051, the Site view for the Tower page?   main recommends approve  12 min [D][I] │
│      <the item's body, its questions and answers>                                                                 │
│      ( approve ) ( check first )   Comment or question [                    ]   [Submit]                          │
│ ▸ shop-api › main-14   Merge PR #321, the refund rounding fix?             main recommends approve  2 h    [D][I] │
│ ▸ codev › review-7     Which of two caching designs for the overview read? review recommends B      1 d    [D][I] │
└────────────────────────────────────────────────────────────────────────────────────────────────┘

Workspaces  4 running · 36 stopped                                   Filter [ workspace, agent or issue ]

▾ codev        3 architects · 4 builders   (3 decisions)                                        [D][I]
    ● main        architect   Working · 2 min                                                   [D][I]
        ○ aspir-2045  <issue title>   review   (at pr gate · 12 min) (PR #2051)                 [D][I]
        ● air-2044    <issue title>   implement 2 of 3                                          [D][I]
        2 finished builders
    ○ review      architect   Idle · 40 min                                                     [D][I]
        ○ aspir-1990  <issue title>   review   (PR #1998)                                       [D][I]
    ○ ide         architect   Idle · 3 h                                                        [D][I]
▾ docs-site    1 architect · no builders   (1 asking)                                           [D][I]
    ◆ main        architect   Asking · at a permission prompt: Bash npm run deploy:preview · 4 min [D][I]
▸ mobile-app   1 architect · 1 builder · idle 2 d                                               [D][I]
▸ Stopped workspaces · 36

● Working  ◆ Asking  ○ Idle  – Stopped          To add, stop, restart or remove a workspace, ask the Site Manager on the left.
```

`[D]` is the Dashboard icon, `[I]` the Codev IDE icon (R9). The architect's rendered mockup (kept
outside the repository) shows the look: the dark Tower palette, one muted machine line, the
Decisions list in a blue-edged panel, then the tree, each row with its two icon buttons on the
right. Where the mockup and this spec differ, this spec wins (named under Constraints).

## Success Criteria

### The machine line (R1)

- [ ] **R1.** One line under the tabs shows: the 1-minute load against the CPU count ("Load 5.6 of
  18 CPUs"), memory available, the lowest free disk, the Codev version, the harnesses signed in, and
  a "Machine details" link that selects the Machine tab. It reads `GET /api/site` (what `afx site`
  reads) and Codev Cloud's status as the page header already reads it; nothing else.
  - Muted when all is well. A figure that needs attention is in the warning colour **and** says in
    words what is wrong. The thresholds (the architect's ruling):
    - any volume under 10 GB free, or under 5% of its size: "Disk 4 GB free on /Volumes/x";
    - memory available under 10% of total: "Memory 1.2 GB available of 32 GB";
    - 1-minute load above the CPU count: "Load 22.1 of 18 CPUs";
    - a harness installed but signed out: "codex signed out";
    - Codev Cloud registered but disconnected: "Codev Cloud disconnected";
    - the Peers panel's own warnings (R14): "this Tower's tunnel is down", "this Tower's clock may
      be off".
  - A figure that cannot be read says "not known" (muted, not a warning). A failed read keeps the
    last reading and says it is the last one, as Home's line does today.
  - Harnesses not installed are left out; under a test Tower ("not checked") the line says so.

### Decisions (R2–R4)

- [ ] **R2. One list of every open decision on this Tower**: the unruled items (no text yet under
  the `**Your word:**` line) under `## Open` in each running workspace's Decisions file, parsed by
  the same parser the Decisions tab uses, from all workspaces together. It is the only list of
  things waiting on the person's word. Porch gates and agents' questions are **not** rows in it: a
  gate shows in the tree (R7), an asking agent in the tree (R8).
  - **Identity.** An item is identified by its workspace and its id together: ids such as
    `main-14` repeat across workspaces. Expansion is keyed by that pair, and draft state is kept
    per workspace (one draft store per workspace's document, as the tab keeps one for its file).
  - **Running workspaces only**, as the issue defines the list: a stopped workspace's hub is not
    there to act on a ruling. So the list is not silent about them, a stopped workspace's row
    carries "N decisions" when the R12 count says it has open items.
  - **Order**, deterministic: oldest stamp instant first; items with no instant (no stamp, or one
    the parser could not convert) after all dated ones. Ties, and items with no instant, by
    workspace name, then by the item's position in its file, last first (the file is written
    newest first, so its last item is its oldest).
  - A row shows `workspace › item id`, the item's question, the recommendation when the item has
    options ("main recommends approve": the parser's recommended option, the first word on the
    `**Your word:**` line, credited to the architect the id's prefix names), its age (`formatAge`
    from the stamp), and the two icons. The row's Dashboard target is that workspace's Decisions tab
    scrolled to this item (R10); its IDE target is the workspace.
  - The header reads "Decisions · N open". Empty: one muted line, "No decisions are open."
  - A workspace with no Decisions file contributes nothing and is not an error.
  - **A file that is not well formed** is shown as the tab shows it, never silently dropped. A
    file Tower cannot read, or whose configured path is invalid or outside the workspace,
    contributes no items and one muted line naming the workspace and the reason. A file-level
    problem (`open-missing`, `open-multiple`, `ruled-multiple`) adds one muted line naming the
    workspace and the problem, in the tab's own words, beside whatever items the parser still
    gives. An item with its own problem (missing or duplicate id, a missing or repeated
    `**Your word:**` line) is listed like any other unruled item; expanded, its card shows the
    problem and is read-only, exactly as in the tab.
- [ ] **R3. A row expands in place** to the item's body (rendered markdown, images, its questions
  and answers) and its ruling controls, using the **same** card, ruling form and draft handling the
  dashboard's Decisions tab uses, and the same rule route for that workspace
  (`POST workspace/<enc>/api/decisions/rule`). A ruling made here is written and delivered exactly
  as one made in the tab, with the same confirmation behaviour: choose a word and/or write a
  comment, then **Submit**; a refusal shows on the card and keeps the draft. There is no second
  ruling path. The first row is expanded when the list has one item; otherwise all start collapsed.
  An unsent draft survives the list's refreshes. A draft whose item left the list or stopped being
  writable before it was sent (ruled elsewhere, edited, the file gone) is **held**, as the tab holds
  it: shown at the top of the Decisions list, naming its workspace and item, read-only, with a
  Discard button, until the person discards it. The Decisions list stays on screen while it holds
  a held draft, even with no item open.
- [ ] **R4. The list stays current without a reload.** Tower has no change signal for a Decisions
  file today (a ruling notifies the hub through its mailbox; an edit by hand or by the hub signals
  nothing), so the list re-reads at the Decisions tab's own cadence (2 s) **only while the Site tab
  is shown and the browser tab is visible**, stopping when either is hidden, and at once after a
  ruling. A ruled item leaves the list when its file changes; a new item appears; an expanded row
  stays expanded and keeps its draft across re-reads. (The architect's condition: had a signal
  existed, the list would follow it with a slow backstop instead.)

### The tree (R5–R8)

- [ ] **R5. Workspace rows.** Each running workspace: name (a link to its dashboard), a summary
  ("3 architects · 4 builders"; "1 architect · no builders"), an "N decisions" chip when it has open
  decisions, an "N asking" chip when agents in it are asking, and the two icons. Its full path is the
  row's tooltip (shown in full in the Machine tab); it is not printed on the row. A collapsed row
  adds "idle 2 d" when none of its agents is working and its activity time (R8a) is a day old or
  more.
- [ ] **R6. Architect rows** under their workspace: state glyph, name, the word "architect", the
  state in words with its age ("Working · 2 min"; "Asking · at a permission prompt: Bash npm run
  deploy:preview · 4 min", what it asks worded by `describeNeedsInput` as everywhere else: the
  architect's ruling of 3 Dec), and the two icons. `main` first, then by name. A running workspace
  with no architect shows a row "no architect" for any builders it has.
- [ ] **R7. Builder rows** nested under the architect that spawned it (`spawnedByArchitect`). A
  builder with no recorded owner goes under `main`, or under "no architect" when there is no `main`.
  A builder whose recorded architect is not running goes under a row for that name, in the Stopped
  state. The row shows: state glyph, builder id, issue title, protocol phase with plan progress
  where porch has it ("implement 2 of 3"), a **neutral** chip when it is at a human gate, with the
  gate's name and the waiting time ("at pr gate · 2 h"), a PR chip when it has one (number; and
  "merged" from `status.yaml`, "draft" from the cached PR list, where known), and the two icons. The
  builder's state word is the glyph's tooltip and accessible name, not printed, except that an
  asking builder prints what it asks.
  - **Finished builders** (phase `verified` or `complete`, or exited with a merged PR) fold into one
    line per architect, "N finished builders", which expands in place.
  - **Stopped workspaces** are one collapsed group at the bottom, "Stopped workspaces · N". When
    any of them has open decisions, the group's own line says so, collapsed or not ("Stopped
    workspaces · 36 · 2 with open decisions"), so they are not hidden one level down (the
    architect's addition).
    Expanded, each is a row with its name (path as tooltip), an "N decisions" chip when its file
    has open items (R2), and one **Start** button, which starts it as today's Start does; a failed
    start says why beside the button. This is the only action button on the panel. A stopped
    workspace's row is name, chips and Start, with **no open icons**: the issue's "a row with its
    name and one Start button" (the architect's ruling of 3 Dec, in the PR review).
- [ ] **R8. States** come from the served agent state through the SDK's helpers, so this page, the
  dashboard and the VS Code sidebar never disagree, shown as a glyph **and** a word, the shapes
  different as well as the colours:
  - **Working** (filled circle): served `working`, not stale.
  - **Asking** (diamond): served `needs-input`, with what it asks (`describeNeedsInput`, as the
    dashboard words it).
  - **Idle** (ring): served `idle`, or a stale `working`.
  - **Stopped** (dash): an agent whose process exited (served `dead`), worded **"Exited"**; and a
    named architect that is not running.
  - A builder at a gate keeps its own activity state and carries the gate chip; there is no
    separate gate state.
  - An agent Tower serves no state for reads by the SDK's PTY-silence rule: idle when silent past
    its threshold, otherwise working.
- [ ] **R8a. Order.** Workspaces: by the name the row shows (case-blind, numbers by value), ties by
  path; the running rows and the stopped group are each in this order. Open decisions, an agent
  asking and recent activity do not move a row: its chips and state show them. (Issue #2138, the
  owner's ruling after using the page: this order replaced "open decisions first, then an agent
  asking, then by most recent activity", and for stopped workspaces "open decisions first, then the
  most recently used", because rows that moved whenever a decision opened or an agent went idle
  could not be found.) A workspace's **activity time**, which R5's "idle 2 d" reads, is *now* while
  any of its agents is working; otherwise the newest served-state change of its agents
  (`agentState.since`, the moment each went idle, asking or exited; `lastDataAt` for an agent Tower
  serves no state for). PTY output is never the clock. Architects: `main` first, then by name.
  Builders: asking, then at a gate, then working, then idle, then by id.
- [ ] **R8b. Expansion.** Expanded by default: every running workspace with an open decision, an
  agent asking, or an agent working; the others start collapsed to their row. What the person
  expands or collapses (workspaces, finished-builder folds, the stopped group) is remembered in the
  browser per row; a malformed or unknown stored value falls back to the default.
- [ ] **R8c. Filter.** One text box narrows the tree as the person types, matching workspace name,
  architect name, builder id, and issue title or number (case-insensitive). A match keeps its
  ancestors visible and expands them (a finished builder that matches is shown unfolded). Clearing
  the box restores the remembered expansion. With no match, one line says so.
- [ ] **R8d. Live.** The tree updates from Tower's event stream (the page's one stream; no second
  one is opened) and a slow poll as a backstop, without collapsing what is open, moving the scroll
  position or stealing focus. A row that changes state changes in place. Ages refresh at least once
  a minute without a read.

### The open icons (R9–R11)

- [ ] **R9.** Every running workspace's row, every architect and builder row and every Decisions row
  has the same two icon buttons, in the same order, each with a tooltip and an accessible name naming its target
  ("Open main's terminal in the dashboard", "Open aspir-2045's worktree in the Codev IDE"):
  1. **Dashboard**: Codev's dashboard for that workspace in another browser tab, at that agent's
     terminal for an architect or builder row (`?tab=architect`, `?tab=architect:<name>`,
     `?tab=<builder's tab id>`), at the Decisions tab and item for a Decisions row.
  2. **Codev IDE**: the Codev IDE workbench in another browser tab, as today's "Open IDE" opens it
     (locally after the key-gated cookie mint; through Codev Cloud straight to the workbench). The
     folder is the workspace for a workspace, architect or Decisions row, and **the builder's
     worktree** for a builder row.
  - The row's name is itself a link with the Dashboard target. Nothing on the panel replaces the
    page: every link opens another tab.
  - When the IDE server is not available, the IDE icon is shown disabled with the reason as its
    tooltip, not hidden.
  - A row with no live terminal behind it (the "no architect" row, an architect that is not
    running, an agent that exited) keeps both icons: its Dashboard icon opens the workspace's
    dashboard without a tab, and is named so ("Open codev's dashboard"); its IDE icon opens the
    workspace, or the builder's worktree for a builder row.
  - Each target is one small, separately tested function, so a third surface or a change of target
    is a local change.
  - A stopped workspace's row has no open icons: it is name, chips and Start (R7). "Every workspace
    row" in the first draft was loose wording; the issue gives a stopped row only its name and one
    Start button (the architect's ruling of 3 Dec, in the PR review).
- [ ] **R10.** The dashboard accepts `?tab=decisions&item=<id>`: it opens the Decisions tab and,
  once the tab's first document has arrived, scrolls that item's card into view and focuses it.
  The shared card carries a stable anchor derived from its item id for this (today its ids come
  from `useId()`). The item target is kept until that first document arrives, though the tab's
  deep-link handling removes `tab` from the URL at once; an id the first document does not hold
  opens the tab alone, and a failed first read keeps the target for the next one.
- [ ] **R11.** If the Codev IDE does not accept a builder's worktree as its folder (the workbench or
  its sidebar refuses it), the architect is told before any fallback is chosen. (Expected to work:
  the IDE's sidebar already handles a window rooted at a worktree, #1809.)

### Site data (R12–R13)

- [ ] **R12. The machine report gains** (contract `SiteStatus` in `packages/types`; served by
  `GET /api/site` and printed by `afx site --json`, and in words by `afx site`), for every known
  workspace, running or not:
  - `SiteWorkspace.decisionsFile: boolean | null`: whether it has a Decisions file at its
    configured path; null when that cannot be told (an invalid configured path, an unreadable
    directory).
  - `SiteWorkspace.openDecisions: number | null`: its unruled items under `## Open`, by the tab's
    parser; null when there is no file or it cannot be read.
  - `SiteWorkspace.decisionsReason: string | null`: why either is null; null when both are set.
  - `SiteAgent.spawnedByArchitect: string | null`: for a builder, the architect recorded as its
    spawner; null for architects, shells, and a builder with none recorded.
- [ ] **R13. Two site-level reads beside `/api/site`**, so the page never calls a workspace's
  overview or decisions route to build the Site tab:
  - **The agents read**: every known workspace (running and stopped, with name, path, whether
    running, last used), and for each running one its architects and builders with exactly the
    facts the tree shows: served state and its time, last output time, what it asks; a builder's
    issue id and title, protocol and phase, plan progress, gate name and time, owner, worktree,
    PR number and merged/draft where known, dashboard tab id; and the IDE's availability with the
    reason when it is not. Built from the same functions the workspace overview uses (builder
    discovery, the builders table, `serveAgentState`, `liveArchitects`), so a builder's phase,
    gate, owner, served state and PR are the same facts everywhere. It never waits on the forge:
    issue titles and drafts come from what the overview cache already holds, and are reported
    "not known" otherwise (a builder's title then falls back to its `status.yaml` title, as the
    dashboard's does on a cold cache).
  - **The decisions read**: for each running workspace, whether it has a Decisions file, its
    path and version, every item under `## Open` as the tab's parser gives it (ruled ones
    included, so the shared draft handling can tell an item ruled elsewhere from one that is gone,
    and word a held draft exactly as the tab does), the file-level problems, and the reason when it
    cannot be read. The list shows the unruled items.
  - **Caching.** Tower caches each file's parse by its modification time at the file system's full
    resolution, its size and its inode, so a read with nothing changed resolves the configured path
    and stats the file, and neither reads nor parses it. A file holding a date-less stamp (which the
    parser reads as *today*) is re-parsed on every read, as the tab's route does, so ages and order
    stay right across midnight. An edit that leaves all three keys unchanged is missed until the
    next edit; that is accepted. The R12 counts in `/api/site` come from the same cache.
  - **Names and contracts**: `GET /api/site/agents` answers `SiteAgentsReport`, and
    `GET /api/site/decisions` answers `SiteDecisionsReport`; both contracts live in
    `packages/types` beside `SiteStatus`, so Tower and the page share them (#1189).
  - Both are machine-scope routes, reachable through Codev Cloud's proxy by relative URL, spawn no
    process and make no call off this machine (no forge, no cloud). One loopback check of the IDE
    server's recorded port is allowed, for requests that came through Codev Cloud only, as
    `/api/status` already makes for the dashboard's IDE link (#1914): there a dead IDE server would
    fail the first click, since the cloud path cannot restart it. Its answer is held for about 10 s, so
    a dead port costs its 1 s connect timeout at most once per period, never once per read (the
    architect's ruling in the phase 3 review, amending "make no network call"). Their budget is
    measured, not asserted from a syscall count:
    with 50 workspaces known and 15 running, a test times each read and the R12 additions to
    `/api/site`, and the plan sets the bound (well under the 2 s poll).
- [ ] **R13a. When a read fails**, the panel says so and never shows an empty site as if it were
  true:
  - **First read fails**: the tree (or the Decisions list) shows one line, "Could not read the
    site's agents: <reason>" (or "…the open decisions…"), and retries on its next turn.
  - **A later read fails**: the last good data stays on screen, with one muted line saying it is
    as read at a time and why the latest read failed (as Home's machine line does today); the next
    good read clears it.
  - **One workspace fails inside a read** (its builders cannot be discovered, its Decisions file
    cannot be read): the read still answers for every other workspace; that workspace's row (or a
    line in the Decisions list) carries the reason, and the others are unaffected. The contract
    carries a per-workspace reason for this.
  - An unreachable Tower (the event stream and both reads failing) is shown once, not per row.

### The rest of the page (R14–R18)

- [ ] **R14. Peers moves to the Machine tab**, unchanged, below what is there (the architect's
  ruling; this amends the issue's "Machine is unchanged"). Its tunnel-down and clock warnings also
  appear in the machine line in words (R1).
- [ ] **R15. Removed**: Stop and Restart (on workspaces and on the Site Manager pane), the
  per-workspace New Shell row, the path copy button, the Launch form and its autocomplete, the
  Recent Workspaces cards, and the page's own copies of the code behind them. The API routes and
  `afx` commands stay. An `overview-changed` event no longer pops a toast or a browser
  notification: it refreshes the Site tab. Other events still toast as today.
- [ ] **R16. The Site Manager pane** keeps its name and state. When the Site Manager is not running
  (`stopped`, `off`, `failed`) the header shows the reason and one Start button (for `off`, still
  labelled "Start for this session", since that is what it does). While it is starting, running or
  not ready there is no button. **This amends Spec 2041** for the pane only: its rule that
  *starting*, *running* and *not ready* offer Stop and Restart, and its left-pane states "with Stop
  and Restart", no longer hold for the page. The `afx manager start|stop|restart` commands and the
  routes keep that rule unchanged; stopping or restarting a running Site Manager is now
  `afx manager stop|restart`, which the docs say. The footer's "ask the Site Manager" is about
  workspaces, not about itself.
- [ ] **R17. The footer**: the state legend (● Working · ◆ Asking · ○ Idle · – Stopped) and "To add,
  stop, restart or remove a workspace, ask the Site Manager on the left."
- [ ] **R18. Renamed tab**: "Site" in the tab strip; a remembered `home` from before reads as Site.
  The cloud connect control in the header stays as it is.

### Build, accessibility and layout (R19–R22)

- [ ] **R19.** The Site tab is a React component in the pane's bundle (`apps/web`,
  `vite.pane.config.ts`), mounted by `tower.html` in place of Home's markup, using the SDK helpers
  and the shared Decisions components from `packages/workspace-views`. The bundle stays one
  self-contained script and one stylesheet: no `eval` or `new Function`, no `data:` fonts, nothing
  from another host. The tree uses an established, maintained, permissively licensed library for
  keyboard movement, expand/collapse and ARIA semantics, and icons come from an SVG icon set, both
  tree-shaken; no CSS framework. The PR states the bundle's size before and after.
- [ ] **R19b. The escape hatch** (the architect's ruling). The landing page is the person's way in to
  every workspace, and remotely their only door, so the Site tab never depends on the bundle alone.
  When the pane's script is missing, fails, or offers no Site view, `tower.html` itself shows, under
  one line saying the Site view could not be shown, a plain list of the running workspaces from
  the status data it already reads, each name a link to its dashboard in another tab, and the
  stopped ones each with its Start button. No tree, no decisions, no icons. This is how Spec 2041's
  rule that the right pane works without the pane's script holds here: the Machine tab works fully,
  and the Site tab keeps the way in. A Playwright test blocks the pane's script and follows a
  workspace link.
- [ ] **R19c. The pane's files are cached and compressed** (the architect's ruling; the cloud's proxy
  cannot pass a 304 or a 204 today, so neither is ever answered). `tower.html` references the pane's
  script and stylesheet at URLs carrying a hash of the bytes Tower serves; Tower answers a URL whose
  hash matches with `Cache-Control: public, max-age=31536000, immutable`, and any other request for
  those files (no hash, or a stale one) with `no-cache`. When the request accepts gzip, the answer is
  gzipped, compressed once per version of the file and kept in memory, never per request, with
  `Vary: Accept-Encoding`; a client that does not accept gzip gets the plain file. Tests: the
  page's reference changes when the file's bytes change; the hashed URL answers immutable and the
  bare one no-cache; both encodings, locally and through the prefix stand-in; no route added here
  answers 304 or 204.
- [ ] **R19a. Item content stays inert.** Decision items from every workspace now render in the
  Tower page, which holds Tower's key header and mints the IDE cookie. Their markdown goes through
  the same renderer and sanitizer as the tab (`renderMarkdown`, DOMPurify the sole raw-HTML
  guard), links in items open only `http(s)` URLs in a new tab with no opener (others inert), and
  an image named by a workspace path loads only through the workspace's decisions image route; an
  `http(s)` `<img>` loads as the Decisions tab loads it today (#1938), one card and one behaviour in
  both places. Item content never reaches the page's script scope or its auth helpers. A test
  renders an item carrying `<script>`, an `onerror` handler and a `javascript:` link in the Site
  list and finds all three inert.
  - **The tradeoff** (the architect's ruling of 3 Dec, PR review): on the local page an `http(s)`
    image makes the browser fetch that third-party URL; under Codev Cloud the policy's
    `img-src 'self'` refuses it. The item's author is the person's own agent.
  - **An allow list, not a strip list** (the same ruling): after the renderer's own sanitizer, the
    card passes the HTML through DOMPurify once more, allowing only what markdown writes (headings,
    paragraphs, breaks and rules, emphasis, `s`/`del`, code, blocks, lists, links, images, table
    parts, `details`/`summary`, `kbd`, `sub`, `sup`, `span`, `div`) and the attributes `href`,
    `src`, `alt`, `title`, `class`, `colspan`, `rowspan`, `align`, `start`, `tabindex`. No
    `<style>`, no `style` attribute, no SVG, `picture`, `source`, media or `id`; a table's markdown
    alignment is carried as `align`. So `<img src>` is the only attribute that fetches, and the
    image rule above is the whole rule. One test per refused kind, one for an unknown element and
    attribute, and one that everything markdown writes survives.
- [ ] **R20. Accessible.** Tree semantics with arrow-key movement (up/down between rows, right/left
  to expand/collapse, Home/End), visible focus on every control, every icon button named, state
  never by colour alone, text contrast of at least 4.5:1 on the page's dark background (checked
  for every text colour the panel uses).
- [ ] **R21. Widths.** The panel matches the design at 1440, 1024, 700 and 360 px. At narrow widths
  a row wraps to two lines with its icons still on its right; nothing scrolls sideways.
- [ ] **R22. Both trees and the docs.** The Site Manager's role (`codev-skeleton/roles/site-manager.md`,
  "this landing page"), `codev/resources/arch.md`'s landing-page paragraph, and any doc or skill that
  describes the Home tab, its cards, Stop/Restart or the Launch form, are brought in step, in
  `codev/` and `codev-skeleton/`.

### Verification

- [ ] Unit tests for: ordering (workspaces, architects, builders), default expansion, the filter,
  remembered expansion (including malformed and unknown stored values), the owner fallback (no
  owner → `main` → "no architect"; owner not running), state mapping (each served state, stale
  `working`, no served state), the Decisions list's membership, order (with its tie-breakers) and
  empty state, identity by workspace and id (duplicate ids across workspaces), held drafts, the
  failure states of both reads (first, later, one workspace), the machine line's thresholds, and
  each icon target (locally and under a prefix, and for rows with no live terminal).
- [ ] The site reads are covered for: a workspace with no architect, a builder with no recorded
  owner, a stopped workspace, an overview cache that is cold, a workspace with no Decisions file, an
  unreadable or malformed one, and ruled items (left out). `afx site --json` carries the R12 fields.
- [ ] Playwright, on a test Tower: keyboard use of the tree; live update without losing place
  (expansion, scroll and focus kept while a row changes state); the narrow layout (no sideways
  scroll at 360 px, icons on the right); a Decisions row expands and rules through the existing
  route and the item leaves the list; each icon opens the right target in another tab, locally and
  under the prefix stand-in (the existing prefix tests are extended); a builder row's IDE icon
  opens that builder's worktree; no Stop or Restart button anywhere; the pane shows Start only when
  not running.
- [ ] The parity and proxy suites from Spec 2041 still pass; their tests of removed controls are
  replaced by tests of what replaces them, and every other suite that drove Home's cards is moved
  to the tree.
- [ ] Screenshots at 1440, 1024, 700 and 360 px, taken with Playwright against a test Tower holding
  at least: two running workspaces, two architects in one, builders at a gate, working, idle and
  finished, one agent asking, open decisions in two workspaces, and stopped workspaces. They stay
  local (they show a machine's paths); the PR says what each shows.
- [ ] The Windows workflow is run on the branch (this touches Tower's routes) and linked in the PR.
- [ ] Under the prefix stand-in, a Decisions item carrying an image shows today's truth under the
  cloud's policy (`img-src 'self' data:`, no `blob:`): the image is refused, the card's "Image not
  loaded" note stands in its place, and the item can still be ruled. A comment names the cloud's
  proposed change adding `blob:` to `img-src`, which will flip it (the architect's ruling: that fix is
  the cloud's, and nothing changes in the card's loading here).

## Constraints

- **The design is decided** (issue #2045, as rewritten after the owner's question about gates, and
  the architect's answers of 2 Dec). The architect's rulings fixed in this spec: decisions-only
  list; a dead agent is the dash with "Exited"; no diamond for a gate (the diamond is only
  `needs-input`, worded "Asking"); a builder's state word is its glyph's tooltip and accessible
  name, not printed, except an asking builder's ask; architect rows print the word; Decisions rows
  are `workspace › item id`, the workspace chip counts its open items, and architect rows carry no
  decisions mark; the machine-line thresholds in R1; workspace activity is the newest served-state
  change; Peers moves to Machine; the PR chip shows number, merged and draft but no checks; the
  toast-per-event bug is fixed in place; the R12 field names; an expanded row rules exactly as the
  tab does; the recommendation is the parser's recommended option credited to the id's architect;
  `?tab=decisions&item=<id>` is in scope; two reads beside `/api/site`, the decisions read cached by
  modified time and polled only while visible.
- **Where this spec departs from the mockup**, and why:
  - An expanded Decisions row rules with the Decisions tab's form (choose a word, optional comment,
    Submit), not with the mockup's one-click buttons: the issue requires the same component and
    confirmation behaviour (accepted by the architect).
  - The PR chip shows no "checks pass/fail": no Tower cache holds check results, and the site read
    makes no forge call (the architect's ruling).
  - At narrow widths a row's icons stay on its right (the issue's rule), where the 700 px mockup
    wraps some below.
- **"Needs you" is not defined here.** States come from the SDK helpers (`agentAttentionState`,
  `architectAttentionState`, `describeNeedsInput`, `formatAge`). A case the page needs that they
  lack is added to the helpers, not to the page. The age wording of the design ("12 min", "2 h")
  is a word form of `formatAge`'s, added to the helper **beside** the compact form, which the
  dashboard and the VS Code sidebar keep ("12m", "2h").
- **One ruling path**: `POST …/api/decisions/rule`, through the shared Decisions components.
- **Codev Cloud's content policy** (`prefix-stand-in.ts`'s `CLOUD_CSP`): same-origin only, inline
  scripts and styles allowed, no `eval`, no `data:` fonts; every URL relative so the page works
  under `/t/<tower>/`; nothing under `/__tower/`.
- **Server/client isolation** (#1189): codev-core and codev-sdk never import each other; shared
  shapes live in `packages/types`; the SDK stays environment-agnostic.
- **Machine scope**: the new reads belong to no workspace; `global.db` rows with a NULL workspace
  (the Site Manager) are filtered, never listed as a workspace.
- **Test rules from Spec 2041**: a test Tower never uses port 4100 or `~/.agent-farm` (keep the
  suite's guard); never start a real harness from a test; never launch the interactive codex CLI;
  screenshots showing this Mac's paths are never attached to a public PR; ask before anything that
  loads the machine, such as full suites in parallel.
- **Windows**: paths reach the IDE as URI paths (`ideFolderUriPath`); workspace keys use
  `workspaceKey()`'s spelling.
- **Out of scope**: the Site Manager's terminal, the cloud page, any action on a workspace other
  than Start, opening a desktop editor. The Machine tab changes only by receiving Peers.

## Assumptions

- The served agent state (Spec 1595) is available for the agents of every supported harness that
  reports lifecycle events; for the others the PTY-silence fallback applies (R8).
- A Decisions item's id prefix names the architect that wrote it (`<architect>-<n>`, the decision
  protocol's rule); an id that does not follow it shows as written and recommends nothing on its
  behalf.
- The overview cache's forge data (issue titles, PR drafts) is warm for workspaces whose dashboard
  or VS Code sidebar has been open; on a cold cache the Site tab shows local facts only, and that
  is acceptable.
- `status.yaml`'s `pr_history` (written by `porch done --pr/--merged`) is the local source of a
  builder's PR number and merged state.
- The Codev IDE (`/ide/?folder=`) opens any local directory, a builder worktree included (R11 checks it).

## Solution Approaches

### Approach 1: Fold everything into `GET /api/site`

Add the tree and the decision items to `SiteStatus` and have the Site tab read only `/api/site`.

- **Pros**: one route, one contract; `afx site --json` shows everything.
- **Cons**: `/api/site` reads the process table, `statfs` and `sysctl`; it is built for a 10 s
  cadence. The tree must follow events (an agent's state changes every few seconds across 15
  workspaces) and the decisions list a 2 s poll, so every event would re-run the census. `afx site`'s
  output would balloon with per-builder detail a person reading it does not want.
- **Risk**: load on Tower's event loop and on the machine, grows with open pages.

### Approach 2: Keep `/api/site` as the machine report; add two light reads beside it (recommended)

`/api/site` gains only the small per-workspace and per-builder facts other readers asked for
(R12). The tree comes from an agents read, followed on events with a 15 s backstop; the decision
items from a decisions read at the tab's 2 s cadence while the Site tab is shown. Both reuse the
overview's and the Decisions tab's own functions; neither spawns a process or calls the forge.

- **Pros**: each read is cheap and has one cadence; the facts are the overview's; the machine
  report stays readable; the decisions poll is file stats when nothing changed.
- **Cons**: two new routes where the issue imagined one (accepted by the architect on 2 Dec, on
  the condition that the decisions read is cached by modified time and polls only while visible).
- **Risk**: low. The agents read must not grow into a second overview; it serves only what the tree
  shows.

### Approach 3: The page reads each workspace's overview and decisions itself

- **Cons**: forbidden by the issue (one site-level read); N requests per refresh; overview builds
  may wait on the forge. Rejected.

### The tree: library choice

- **React Aria Components' `Tree`** (Apache-2.0, Adobe, maintained): keyboard movement,
  expand/collapse, typeahead and focus management; renders the `treegrid` pattern, which is the ARIA
  pattern for a tree whose rows hold links and buttons (a plain `tree` may not contain focusable
  children). Unstyled, no CSS injected, no `eval`; ESM and tree-shaken. Recommended, subject to the
  measured bundle cost (the PR states it).
- **A hand-written `treegrid`**: no dependency, but re-implements roving focus, row/cell movement
  and expansion semantics that the library has tested across screen readers. Rejected unless the
  library fails the content policy or its cost is out of proportion.
- **react-arborist / other tree widgets**: built for file trees with drag and virtualisation,
  heavier, weaker on interactive cells. Rejected.

### Icons

**Lucide** (`lucide-react`, ISC): inline SVG React components, imported one by one so only the
used icons ship; no font, no `data:` URL. Recommended. Hand-drawn SVGs are the fallback if the
package's import fails to tree-shake.

### Reusing the Decisions view

Export, from `packages/workspace-views`, the pieces `DecisionsView` already has inside it (the item
card, its markdown and ruling form, held drafts, and the draft reconciliation), and have both
`DecisionsView` and the Site list compose them; each Site row gets a host bound to its workspace
(read, rule and image routes under `workspace/<enc>/`), and the Site list keeps one draft store
per workspace, reconciled against that workspace's full `## Open` section, so a held draft is
worded as the tab words it. The tab's behaviour does not change; its
tests keep passing. The alternative, a second form that posts to the same route, would be a second
ruling path and is excluded by the issue.

### How the component gets its data

The page keeps its one event stream, its 5 s status poll and its `/api/site` reading (which the
Machine tab also uses), and hands the Site component the machine reading, the cloud status, the
IDE availability and a nudge per event, through the same kind of small global API the pane exposes
(`mount`, `update`). The component owns its two site reads (coalesced, generation-guarded, never
overlapping). This keeps one source per fact and one event stream, and leaves the tree's logic
unit-testable without the page.

## Open Questions

### Critical (blocks progress)

None open. The six questions of 2 Dec were answered by the architect (recorded under Constraints).

### Important (shapes design)

- **The bundle's cost** of React Aria Components and the shared Decisions components (markdown-it
  and DOMPurify, already in the dashboard's bundle but new to the pane's). If the measured growth is
  out of proportion, the architect is told with the numbers before a lighter choice is made.

### Nice-to-know

- Whether the owner reads "the two supported IDEs" as these two surfaces; the icon targets are
  isolated so a change is local.
- Whether a later change should give the overview a decisions-changed event, so the 2 s poll could
  become event-driven for the tab and the Site list alike.

## Test Scenarios

**Functional**

1. A Tower with two running workspaces; one with architects `main` and `review`; builders at a gate,
   working, idle, exited with a merged PR, verified; a builder with no recorded owner; one agent in
   `needs-input` with a permission detail; decisions open in two workspaces (one ruled item still
   under `## Open`); three stopped workspaces. The tree, chips, states, order and default expansion
   match R5–R8b; the Decisions list holds exactly the unruled items, oldest first; the ruled one is
   absent.
2. Expanding a Decisions row shows its body and form; choosing a word and Submit writes the ruling
   through `POST …/api/decisions/rule`; the item leaves the list without a reload; the same item in
   the dashboard's Decisions tab shows the ruling.
3. A ruling refused (the item changed meanwhile) shows the refusal on the card and keeps the draft.
3a. Two workspaces each with an open `main-1`: both are listed, each expands, and drafts and
    rulings stay with their own workspace's item and file.
3b. A draft is typed, then the item is ruled in the dashboard's tab: the draft is held at the top of
    the Decisions list, naming workspace and item, until discarded.
3c. Unstamped items, and equal stamps in two workspaces, order by workspace name, then by position
    in the file, last first.
3d. The agents read fails once after a good read: the tree stays, marked as of its time; the next
    good read clears the mark. A failing first read shows the reason, not an empty tree. A
    workspace whose builders cannot be discovered shows its reason on its row; the rest render.
4. An agent moves working → asking → working: the row changes in place; an expanded workspace stays
   expanded; the scroll position and the focused row are kept.
5. Filter "2044" shows only `air-2044` with its architect and workspace, expanded; clearing restores
   the remembered expansion.
6. Each icon on each row kind opens the right URL in a new tab, at `/` and under `/t/<tower>/`; the
   IDE icon on a builder row opens `ide/?folder=<worktree>`; with no IDE server the icon is disabled
   with the reason.
7. Start on a stopped workspace launches it; it moves into the running tree.
8. The Site Manager pane in each state: Start only for stopped/off/failed; no Stop or Restart
   anywhere on the page.
9. Machine line: each threshold crossed shows its words in the warning colour; all well shows muted
   figures; an unreadable figure shows "not known".
10. Peers panel appears on Machine (registered Tower) and not on Site; its warnings reach the line.

**Edge cases**

- No running workspaces: the tree says so and points to the Site Manager; stopped group present.
- A running workspace with no architect but builders: "no architect" row.
- A builder whose recorded architect has left: a Stopped row under that name.
- Overview cache cold: titles from `status.yaml`, no draft marks, no errors.
- No Decisions file: nothing. An unreadable file or an invalid `dashboard.decisionsFile`: no items,
  one muted line with the workspace and the reason. A file-level problem (`open-missing`,
  `open-multiple`, `ruled-multiple`): one muted line in the tab's words, plus whatever items the
  parser gives. An item with its own problem: listed; expanded, its card shows the problem and is
  read-only.
- Remembered expansion holding junk JSON, unknown keys, or non-boolean values: defaults.
- 50 known / 15 running workspaces: both reads answer within budget.
- An item id with no architect prefix; an item with no options; an item with no stamp.

**Non-functional**

- Bundle: one script, one stylesheet; no `eval`/`new Function`/`data:` font (the existing pane test).
- Contrast of every text colour on its background ≥ 4.5:1 (computed in a test).
- 360 px: `document.scrollingElement.scrollWidth <= clientWidth`.
- The page holds one event stream (Spec 2041 test 19 still passes).

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| React Aria's Tree adds more to the bundle than expected, or its `treegrid` keyboard model fights interactive cells | Medium | Medium | Measure before committing; Playwright keyboard tests; tell the architect with numbers before switching |
| The shared Decisions components drag markdown-it/DOMPurify into the pane bundle | High | Low | Measured and stated; it is the cost of "the same component"; CSP-safe |
| Refactoring `DecisionsView` changes the dashboard tab's behaviour | Medium | High | Its existing tests (`DecisionsView.dashboard-host`, workspace-views tests) must pass unchanged; the refactor only moves code |
| The agents read grows into a second overview build and slows Tower | Medium | Medium | It reuses discovery but skips the forge, backlog and artifact scans; a test bounds its time at 15 running workspaces |
| Live updates reorder workspaces under the person's cursor | Medium | Medium | Order changes only on state changes, not PTY output; focus is held by row key; scroll anchoring |
| Removing Home's markup breaks other suites that drove its cards (`tower-integration`, `dashboard-bugs`, parity, prefix, IDE-link suites) | High | Medium | Migrate each to the tree's selectors in the same PR; list them in the review |
| The IDE refuses a worktree folder | Low | Medium | Checked early (R11); the architect decides any fallback |
| The owner, now seeing it, asks for changes | Medium | Low | Ordering, row content and icon targets live in small separate functions |

## References

- Issue #2045 (rewritten 2 Dec after the owner's question about gates); the architect's answers of
  2 Dec in the builder thread.
- Spec 2041 (Site Manager and the two-pane page): `codev/specs/2041-site-manager-a-machine-scope-a.md`,
  review `codev/reviews/2041-site-manager-a-machine-scope-a.md`, PRs #2042 and #2043.
- Spec 1595 (served agent state); Spec 1819 and #1938 (Decisions tab, rulings, images);
  `codev/resources/decision-protocol.md`; Spec 1963 (shared workspace views); Issue #2036 (shared
  overview builds); #1809 (IDE windows rooted at a worktree); #1869 and #1914 (Open IDE and its
  cloud path).
- `packages/sdk/src/builder-helpers.ts`; `apps/vscode/src/views/architect-tree.ts` and
  `builder-grouping.ts` (the VS Code Agents tree's architect grouping).
