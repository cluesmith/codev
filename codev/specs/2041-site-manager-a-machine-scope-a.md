# Specification: Site Manager — a machine-scope agent in Tower, and a two-pane Tower landing page

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue: #2041. The issue is the whole brief (it came from the owner through the Codev Cloud
architect); this spec adds no scope beyond it, and where the owner has since ruled, his ruling
overrides the issue. The issue's open points are answered below with a recommendation each.

**The shape, in two sentences.** The Site Manager is an agent that belongs to the machine, not to
a workspace: it runs in its own directory, `~/.agent-farm/site-manager/`, and starts automatically
with Tower. Tower's page is the agent on the left and the displays on the right — always two panes,
never three.

## Problem Statement

Every agent in Tower today belongs to a workspace. Nothing on a machine is responsible for the
machine itself: creating, adopting, starting, stopping and removing workspaces; watching the disk,
memory and load the workspaces share; keeping Codev installed and each harness signed in; being the
one agent that other agents and the person can ask about the machine.

Today the person does these by hand, from a terminal or from Tower's landing page, and an
architect that wants to know whether the machine can take another builder has no one to ask. The
landing page itself is a list of workspaces and their links, with no conversational surface for
the machine at all.

Affected: the person who owns the machine (the primary user), architects and builders on the
machine (who gain an agent to ask), and Codev Cloud users who reach the landing page through the
cloud's proxy at `/t/<tower>/`.

### Vocabulary

Settled by the owner, used throughout:

- **site** — a machine with its Tower.
- **Site Manager** — the one agent of a site, tied to no workspace.
- Architect, builder, Tower and workspace keep their meanings. "Workspace" is not renamed
  anywhere in this project.
- **machine scope** — this spec's name for "belongs to the site, not to a workspace". It is a
  property of a terminal, a mail row or an identity; it is never a path.

## Current State

Read from `main` on 2026-12-01 and verified against the code. Where the issue's description
differed from the code, the code is what is recorded here.

### Landing page

- `GET /` and `GET /index.html` serve `packages/codev/templates/tower.html` with Tower's local key
  injected (`handleDashboard`, `tower-routes.ts`). It is one static file of 2,310 lines: inline CSS
  and plain JavaScript building the page with `innerHTML`. It is not React and not the dashboard
  app. Title "Agent Farm Tower".
- What it offers, which is the parity inventory for R6:
  - Running workspaces: Open (dashboard, new browser tab), Open IDE (with its cloud-availability
    rules), a link per terminal (architects, builders, shells; each opens `?tab=…&fullscreen=1` in
    a new tab), new shell, Restart (which must not call the stop API, #430), Stop, copy path.
  - Recent workspaces: Start, copy path.
  - Launch New Workspace: path input with autocomplete (`./api/browse`), Launch (`./api/launch`).
  - Peers panel (`./api/peer/panel`, Spec 1967), with its own poll.
  - Codev Cloud: status, connect dialog with device-name validation, disconnect
    (`./api/tunnel/*`), cloud-served detection.
  - Notifications: toasts and browser notifications from `./api/events` (SSE); status poll of
    `./api/status` every 5 s; logout (clears the stored key).
- Every URL in it is relative (`relUrl`, #234), which is why it works behind the cloud proxy.
- Tests that read `tower.html` directly: 7 unit-test files (`bugfix-1599-shell-tunnel-poll`,
  `bugfix-430-tower-restart`, `peer-panel-template`, `pir-1914-ide-cloud-availability`,
  `spec-1658-dashboard-workspace-path`, `spec-1658-ide-folder-uri`, plus `apps/web`'s
  `api-url-resolution`), and 4 Playwright e2e files that drive the page (`tower-integration`,
  `tower-cloud-connect`, `peers-panel`, `pir-1914-ide-link-cloud`).

### The dashboard app (`apps/web`)

- React 19, Vite 6, `base: './'`; builds to `apps/web/dist`, copied into
  `packages/codev/dashboard-dist`, and served at `/workspace/<base64url(path)>/` with the key
  injected before `</head>`.
- Its `Terminal` component needs only a socket path; it authenticates with the injected key and
  carries the socket protocol, resize, reconnect and mobile handling. Two of its features assume a
  workspace: opening a clicked file path in a file tab, and uploading a pasted image.
- Tower accepts a terminal socket that is not under a workspace: `/ws/terminal/:id`.
- `SplitPane` (the dashboard's divider) keeps its split in component state only.
- Tower sends no `X-Frame-Options` or `frame-ancestors` header.
- No production code uses `eval`/`new Function`, a CDN, an external font or a `data:` font.

### Data model (`db/schema.ts`, migrations at v21)

- `terminal_sessions`: `workspace_path TEXT NOT NULL`; `type` has
  `CHECK(type IN ('architect','builder','shell'))`. SQLite cannot alter a CHECK, so a new type is a
  table-rebuild migration (v6–v9 are earlier examples).
- `architect` and `builders`: `PRIMARY KEY (workspace_path, id)`; `architect.session_id` holds the
  conversation id an architect resumes. `mailbox`, `file_tabs`, `cron_tasks` carry
  `workspace_path NOT NULL`.
- `POST /api/terminals` can make a terminal with no workspace, but persists it only for
  `type ∈ {builder, shell}` with a workspace: a workspace-less terminal has no row, is not
  reconnected after a restart, and its shellper is reaped as a husk.
- Who reads `terminal_sessions` as a whole table (not `WHERE workspace_path = ?` or
  `WHERE id = ?`, which can never match NULL): the startup reconcile, the husk sweep's registered
  set, `getAllKnownWorkspacePaths`, `afx whoami`'s running-workspace list, the builder lookup, and
  `afx attach`. Five consumers outside migrations.

### Things keyed by workspace that a workspace-less agent runs into

- The in-memory `workspaceTerminals` map; `resolveLiveSessionForAgent(workspacePath, toAgent)` and
  its reverse `resolveAgentForSession`; the mailbox drain key `(workspacePath, toAgent)`; the
  agent-state identity `(workspacePath, name)` (Spec 1595).
- The startup reconcile deletes and kills a session whose `workspace_path` does not exist on disk
  or is in a temp directory.
- `getAllKnownWorkspacePaths` adds every distinct `terminal_sessions.workspace_path`, so a made-up
  path would appear on the landing page as a workspace — and if it named a real directory (such as
  the Site Manager's home) the reconcile would keep it and it would be listed, launchable and
  addressable as a workspace. A sentinel path is wrong in at least these places.
- The husk sweep counts a shellper as registered only by `terminal_sessions.shellper_pid`. Any
  persistent terminal kept outside that table would be reaped as a husk.
- The architect session holder (#1224, `architect-session-holder.ts`) decides whether a process
  holding a stored conversation id is our own superseded shellper (reclaim and resume) or foreign
  (never touched; mint a fresh id). It proves "our own" by `shellper-main.js` + matching session
  id + matching cwd + matching `CODEV_ARCHITECT_NAME`. A resuming agent with no workspace and no
  architect name has no such proof today: it would either loop on a colliding `--resume` or be
  classified as foreign.
- Role prompts: `resolveCodevFile` and `buildArchitectArgs` take a workspace root and write
  `<workspace>/.architect-role.md`.
- `locateWorkspace` (`tower-messages.ts`) returns `NO_CONTEXT` when an address names no workspace
  and the sender has none.

### Addressing (Spec 1940, `packages/sdk/src/address.ts`)

- `remote = "afx://" [owner "@"] tower "/" workspace ":" agent` — a remote address must name a
  workspace (`REMOTE_NO_WORKSPACE`). `agent` is `architect[:name]` or a local id; the structured
  form `AgentAddress`/`AddressAgent` in `@cluesmith/codev-types` has two agent kinds,
  `architect` and `id`.
- `RESERVED_WORKSPACE_NAMES = ['architect','arch','builder']`, enforced for explicit workspace
  names and for the workspace of a remote address. A local address still matches a workspace by
  directory basename whatever it is.
- A bare `manager` today parses as `{ kind: 'id', name: 'manager' }` — a builder or shell id.
  Ids are generated today (`<protocol>-<n>`, `task-…`, `shell-<n>`), and nothing validates them
  against a reserved list.
- The grammar is more than the parser: `completeAddress` fills in the reader's workspace when an
  address has none (so `manager` read in workspace `codev` would become `codev:manager`), and
  `tryFormatAddress` throws for an address that names a Tower and no workspace, and checks that
  the text it prints parses back to the same address.
- `GET /api/address-book` (Spec 1940) is workspaces → agents; `AddressBookAgent.kind` is the
  closed set `'architect' | 'builder' | 'shell'`. It is read by the CLI and the VS Code extension.
- `afx whoami` resolves builder (worktree cwd) → architect (`CODEV_ARCHITECT_NAME`) → unknown
  (non-zero exit), never guessing.

### Harnesses and config

- Built-in harnesses: `claude`, `codex`, `opencode` (gemini retired, #1338), resolved through
  `HarnessProvider`; custom harnesses from config.
- Only `claude` declares conversation resume (`session.resumeArgs`) and context reset. A Tower
  restart does not need resume: shellpers survive it and Tower reconnects to the live process.
  Resume matters only when the harness process itself exited (crash, reboot).
- Render-gate profiles exist for claude, codex and agy. opencode has none, so mail to an opencode
  agent is held `no-profile` today, for architects as for anyone.
- `loadConfig(root)` merges defaults → framework cache → `~/.codev/config.json` → project → local.
  `shell.architect` / `shell.architectHarness` choose the architect's command and harness.

### Machine-level operations that exist

- Workspaces: `POST /api/launch` (a directory without `codev/` is adopted on launch), `/api/stop`,
  `/api/create` (runs `codev init`), `GET /api/workspaces`, `/api/status`;
  `afx workspace start|stop|list`.
- Health: `GET /health` gives `fleetRssKb`; `afx status` prints Fleet RSS; `afx spawn --max-load`
  gates on the one-minute load. Nothing reports disk.
- `codev doctor` checks dependencies and harness availability. `codev update` refreshes a
  workspace's framework files; it does not update the installed Codev package (the issue's
  "`codev update`" for "Codev installed and current" is corrected here).

### Existing work

No spec, plan or issue for a machine-level agent or a landing-page rework. Nearest: #1566 and
#1963 (VS Code Tower and Cockpit views) and open #1214 (architect identity hardening), which this
touches.

## Desired State

**Its directory.** The Site Manager runs in `~/.agent-farm/site-manager/` (strictly, `site-manager/`
under Tower's resolved agent-farm directory, which honours `CODEV_AGENT_FARM_DIR`), a directory of its own
that is not a repository. It is the agent's working directory and holds its role file and any
notes it keeps; Tower creates it if missing. **It starts automatically** with Tower, in both pull
requests. **The page** is the agent on the left and the displays on the right: tabs about the
whole machine — Home (today's landing page) and Machine (load, memory, disk). A workspace is
never a tab; it opens in its own browser tab, as today.

### What the Site Manager is responsible for

1. Setting up and tearing down workspaces on its machine: create or adopt from a repository, start,
   stop, remove.
2. Watching what the workspaces share — disk, load, memory — and advising on it.
3. Keeping the machine fit to work on: Codev installed and current, each harness signed in.
4. Being the one agent other agents and the person ask about the machine.

It does not do a workspace's work, does not tell an architect what to build, and never approves a
gate. It asks before anything that cannot be undone (removing a workspace's directory, stopping
Tower, upgrading Codev). Per the owner, this is guidance in a role prompt plus sensible commands,
not a permission matrix: the harness is trusted to do sensible things.

### Requirements

The issue's R1–R8 stand as written; this section states what each means concretely.

**R1. One Site Manager per Tower, with no workspace.**
- Its terminal is a persistent terminal of a new kind, *site manager*, in machine scope. Tower
  starts it, persists it, restarts its harness when it exits (with the same crash-loop guard
  architects have), reconnects to it after a Tower restart, never reaps its shellper as a husk, and
  never lists it as a workspace anywhere (landing page, `/api/workspaces`, `/api/status`'s
  workspace list, `afx workspace list`'s workspaces, whoami's running workspaces).
- It has a home directory that is not a repository: `site-manager/` under Tower's resolved
  agent-farm directory — `~/.agent-farm/site-manager/` by default, and wherever
  `CODEV_AGENT_FARM_DIR` points when it is set (#1515), so an isolated test Tower never writes into
  the developer's real home. It is its working directory and holds its role file and any notes it
  keeps. Tower creates it if missing.
- Its identity and resumable conversation id persist in `global.db` in a record of their own,
  beside the architects' (one Site Manager per Tower, so one record).
- It appears in `afx status` under the Tower, not under a workspace: starting / running / not
  ready / stopped / off / failed, with its harness and, when failed, the reason. These are
  Tower's lifecycle states for it; it has no harness attention state (Spec 1595) in this project.
- Resume safety: the session holder gains a machine-scope identity for it — `shellper-main.js` +
  matching session id + cwd equal to its home + its identity variable — so its own superseded
  shellper is reclaimed and resumed, and any other holder of its conversation id is foreign and
  gets a fresh id, exactly as for architects.
- Starting: it starts automatically when Tower starts, in both pull requests, unless the machine
  config turns it off (`siteManager.enabled: false` in `~/.codev/config.json`; default on). See
  open point 4.
- **Never silently stuck.** A harness launched in a new directory may stop at its own folder-trust
  or sign-in prompt before it reaches its ready prompt. Tower watches for the first ready prompt
  after each launch, using the same per-harness screen classification the render gate uses (its
  verdict already tells a clean prompt, `empty`, from a boot, picker or unknown screen,
  `no-composer-marker`). Until
  it appears the Site Manager is *starting*; if it has not appeared within a grace period, it is
  *not ready*, and:
  - `afx status` and `afx manager status` say it has not reached its ready prompt — often a
    folder-trust or sign-in prompt in its terminal — and to run `afx manager attach` to answer it;
  - `/api/status` carries the state, and Tower broadcasts one notification saying the same, which
    today's landing page already shows as a toast and browser notification (so pull request 1
    needs no page change for it);
  - mail to it is held with the existing reason, as for any agent not at a clean prompt, but the
    sender's held response and the held-mail notice say that the Site Manager is not ready
    (waiting on a prompt in its terminal), not merely busy.
  Once a ready prompt is seen it is *running*. For a harness with no screen profile (opencode) the
  state cannot be read, and status says "running (readiness not known)" rather than guessing.
  - *Not ready* is only for a screen the classifier can read that is not a ready prompt past the
    grace period (a folder-trust or sign-in dialog reads as `no-composer-marker`). A screen the
    classifier cannot read at all — it finds a composer but not where it ends (`no-region-end`,
    as on codex while #1858 is open), or the classifier fails — is *unknown*: past the grace
    period the state is *running* with readiness not known, `afx status` and
    `afx manager status` say readiness cannot be read for this harness and name the reason the
    classifier gave, and no notification is broadcast. No guessing either way, and no second
    detector (architect's ruling, phase 4).
  With the landing page of pull request 2 the prompt is simply visible in the left pane.
  - The word is *not ready*, not "waiting", so it is not confused with Spec 1595's
    `needs-input` ("Waiting on input"), which the Site Manager does not have.
  - The state is launch-scoped: it covers the first prompt after each launch, Tower's own and
    each relaunch of an exited harness by its shellper alike; a relaunch is read only once the
    new harness has drawn, never from the screen the exited one left. A harness that
    re-prompts later in its life (an expired sign-in) is covered by what covers any agent: mail to
    it is held and the held-mail notice reaches its senders.
  - A cold boot also shows screens that are not a ready prompt, so the grace period is set from
    measured cold-start times of each supported harness, with margin, not from trust screens
    alone (the plan fixes the figure; at most a minute). A slow boot must not raise the
    notification.
- A person can start, stop and restart it with `afx manager start|stop|restart|status` (pull
  request 1) and from the left pane (pull request 2), and attach a terminal to it with
  `afx manager attach` (as `afx attach` does for a builder; detaching leaves it running).
  Stopping it lasts until it is started again or Tower next starts with it enabled.
  - An attached terminal's resizes go through Tower, so Tower's reading of the screen (readiness,
    and the render gate's) follows the size it is drawn at; `afx attach` does the same for a
    builder or architect. When Tower holds no mirror of the session (Tower not running, or the
    session unknown to it) there is nothing to keep in step: the session is resized directly,
    and the attach says so in one line. When Tower refuses a resize, the
    attach prints the error once and keeps the size Tower has; it never resizes the session
    behind Tower's back. (Architect's ruling, phase 4: a resize sent to the shellper alone left
    Tower's 80x24 mirror reading a 120x36 claude as `busy:no-region-end` from its next turn.)
  - With Tower not running, `afx manager attach` attaches to the Site Manager's recorded
    session directly (its shellper outlives Tower, as every agent's does), as `afx attach` does
    for a builder, and says so. More than one recorded session is refused until Tower reconciles
    them.
  - Which control applies in which state: *starting*, *running* and *not ready* offer Stop and
    Restart; *stopped*, *off* and *failed* offer Start (for *off*, for this Tower session only;
    the config is unchanged). Start leads to *starting*; Stop to *stopped*; Restart is a stop
    followed by a start.
  - Each is idempotent and never yields two Site Managers: Tower serialises them, so
    `afx manager start` racing Tower's own start, or two browser tabs pressing Start, ends with one.
    Start on a live Site Manager and Stop on one that is not live report the current state and
    succeed. The command exits non-zero when Tower is not running or a start fails, with the
    reason.
- With `siteManager.enabled` false, a Tower that finds a persisted Site Manager session does not
  reconnect it: it stops it (shellper ended, session row removed) and reports *off*. Its identity
  record stays, so turning it back on resumes its conversation where the harness can.
- A Tower started by Codev's own test helpers never starts a real-harness Site Manager, whatever
  the ambient `~/.codev/config.json` says: the test off switch is not the user's config file.
  Tests that need one turn it on with a stub harness.
- A Site Manager that cannot start (harness not installed, retired harness, unknown harness) never
  stops Tower from starting or serving; Tower keeps the reason and shows it.

**R2. Any supported harness.**
- Command and harness come from machine config only: `shell.siteManager` in
  `~/.codev/config.json`, falling back to `shell.architect`, then the built-in default; harness
  `shell.siteManagerHarness`, falling back to `shell.architectHarness`, then detection from the
  command — the same rules as architects, through `HarnessProvider`. Project config is never read
  for it (there is no project).
- Its role is injected through the harness's own role injection: its role arguments, or, for a
  harness that reads its role from its working directory (OpenCode's `opencode.json`
  `instructions`), files written into the Site Manager's home, which is Codev's own directory.
  An architect on OpenCode is still refused, since an architect's directory is the person's
  repository. *(Amended 2 Dec 2026, after the by-hand opencode run found the launch refused.)*
- Its role opens with what Codev is: workspaces, architects and builders, the protocols and
  porch, gates, Tower and Codev Cloud, where state lives, and where to learn more. On every
  launch Tower also puts the package's `afx` and `codev` skills into its home, for each provider
  codev init installs (`.claude/skills/`, `.codex/skills/`), by codev init's own copier. The home
  is Codev's directory, so Tower owns and refreshes them, as it does the role. A skill missing
  from the package fails the launch with the reason, as a missing role does. *(Amended 2 Dec
  2026, on the owner's request: the role never said what Codev is, and the skills it pointed to
  were not where it could read them.)*
  Nothing it needs to function is Claude-only. Claude-only extras are optional for it as for architects. In this project it uses
  conversation resume on Claude (stored in its own record, guarded as above) and does not carry
  the lifecycle reporter or context reset.
- Retired harnesses fail closed as they do for architects (#1338).

**R3. Addressable.**
- Locally, the bare word `manager` addresses it from any agent on the Tower:
  `afx send manager "…"`. A bare `manager` always means the Site Manager; it never tail-matches a
  builder id. It works from any workspace and from a terminal in no workspace.
- The structured address gains a third agent kind, `site-manager`, which carries no name and
  never a workspace. The grammar revision (an amendment to Spec 1940's) covers every function that
  defines it, not only the parser:
  - parse: bare `manager` → `site-manager`; `afx://[<owner>@]<tower>/manager` → `site-manager` on
    that Tower — the one remote address with no workspace. Every other remote address still
    requires one.
  - complete: never fills in a workspace for a `site-manager` address (it would otherwise become
    `codev:manager`).
  - format: prints `manager` locally and `afx://[<owner>@]<tower>/manager` remotely, and keeps
    Spec 1940's invariant that printed text parses back to the same address.
  - compare: two `site-manager` addresses on the same Tower are the same address.
  Consumers that switch on the agent kind (CLI, Tower, the VS Code extension) are updated to
  handle it; no extension UI for it is in scope.
- `manager` is reserved beside `architect`, `arch` and `builder`: it cannot be set as an explicit
  workspace name, an architect name, or a builder or shell id. A workspace whose directory
  basename is `manager` still matches in the workspace position (`manager:architect`), as `arch`
  does today; an explicit name already set to `manager` keeps working in the workspace position and
  cannot be newly set.
- A workspace-qualified `manager` (`codev:manager`) reads as an id in that workspace, as today.
  Since ids are generated and none can be `manager`, it reaches nobody, and the refusal says the
  Site Manager belongs to no workspace and is addressed as `manager`. Should an upgraded install
  hold a legacy agent with id `manager` anyway, the bare word goes to the Site Manager and the
  legacy agent stays reachable workspace-qualified.
- Remotely, the parser and the reservation land in this project so the word cannot be taken.
  Delivery between Towers does not (see Out of scope): sending to another Tower's Site Manager is
  refused with a message that says it is not yet deliverable, and an `afx://` address that names
  this Tower resolves locally as other agents' do (Spec 1967 behaviour).
- From the Site Manager: it has no workspace, so an address it writes must name one
  (`codev:architect`, `codev:architect:review`, `codev:spir-42`). A bare `architect` or a bare id
  from it is refused with a message that says to name the workspace — never guessed.
- Its messages arrive with a header that names it as the Site Manager, and a reply line
  `afx send manager "…"` that works from the recipient's terminal. Messages to it name their sender
  by full address, with a reply line that works from its terminal (as cross-workspace mail does).
- `afx workspace list` lists `manager` as a machine-scope agent, apart from (never as) a workspace
  row. The address book response gains a machine-scope slot beside its workspaces — the Site
  Manager's address, whether it is live, and whether this caller can send to it — leaving
  `AddressBookAgent.kind` unchanged. The field is additive, so a client that does not know it is
  unaffected.
- Cross-Tower sending *from* the Site Manager is out of scope and refused with a clear message.

**R4. Knows who it is.**
- Tower injects an identity variable into the Site Manager's terminal only, and clears the
  architect identity variable there. `afx whoami` in its terminal reports a third identity type,
  `site-manager`, with name and address `manager` and no workspace (text and `--json`).
- Absent the variable, whoami does not report site-manager. Both the architect and Site Manager
  variables set is an error, not a guess. Same trust model as architect identity today (#1214).

**Mailbox, render gate, held mail** work for it exactly as for any agent: persist-first, delivered
only onto a render-gate-verified empty prompt, held with a reason when busy or not live, drained
across a respawn, `afx inbox` from its terminal lists and manages its mail, held-mail notices reach
its senders. Mail to it is addressed in machine scope (no workspace, agent `manager`), never under
a workspace. Every mailbox path that selects or updates rows by scope — drain, hold-reason
update, supersede, dismiss, escalation, held counts, held-mail notices, `afx inbox` — matches the
machine scope explicitly; none may rely on `workspace_path = ?`, which never matches it. Mail to
the Site Manager that is accepted is either delivered or visibly held with a reason; it is never
held forever without one.

**R5. The landing page is two panes: the agent on the left, the displays on the right.**

The owner ruled at spec review, overriding the issue's R5 and section D: no workspace is shown
inside the page.

- Left: the Site Manager's terminal. Right: tabs, every one about the whole machine; a workspace
  is never a tab (owner, third review). That is the whole page. Always two panes.
  - **Home**, first: what today's landing page shows (running and recent workspaces with their
    links and actions, launch, peers, Codev Cloud connect, notifications), as now. It also keeps
    one line of machine summary (load, memory, the lowest free disk) that links to Machine.
  - **Machine**, second: what the site status route reports — load averages and CPU count;
    memory (total, free, fleet RSS, and by workspace where available); disk by volume, with the
    workspaces on each; and the per-workspace figures. An unreadable figure shows as unavailable
    with its reason. It also shows the installed Codev version and one line per known harness
    (installed or not, signed in or not). It refreshes every 10 s while it is shown, and not
    while the browser tab is hidden. Home's summary line refreshes no more often than the page's
    existing status poll.
  - The tab bar lives in the right column of `tower.html` beside today's content, in the page's
    own plain style, with no new framework. It is built so a further machine-level tab can be
    added later without reworking the page; only Home and Machine are built now.
  - The active tab is remembered per browser; Home is the fallback (first visit, unreadable
    storage, or a remembered tab that no longer exists).
- A workspace's links open where they open today: its dashboard in another browser tab, a
  terminal link with `?fullscreen=1` in another tab, Open IDE as it does today. Nothing is shown
  in place, and the workspace dashboard is not changed by this project: its `App` and its
  behaviour stay as they are. The owner's "(or local)" leaves
  room for a link that opens somewhere other than a browser tab, as Open IDE does; nothing new is
  built for it.
- A draggable divider between the panes, its position remembered per browser.
- Narrow screens (below 768 px, the dashboard's breakpoint): the same two panes shown one at a
  time, with a switch between them.
- The left pane's states: starting, running and not ready (all three show the terminal, so a
  folder-trust or sign-in prompt is answered right there, with Stop and Restart), stopped (says
  so, with Start), off by configuration (says so and how to turn it on, with a Start button for
  this session), failed (the reason, and a Start button). In every state the right pane works
  fully.
- The left pane is built in `apps/web` from the shared `Terminal`, as a second build entry. Its
  two workspace features are absent there: a clicked file path does not open a file tab (the pane
  simply passes no `onFileOpen`, which is already optional), and pasting an image does not upload
  it (from `/` the upload would go to a route with no workspace and fail silently). Image paste
  is unconditional in `Terminal` today, so it gains an opt-out for that one feature, defaulting to
  today's behaviour; the workspace dashboard is unchanged, and its existing tests prove it.
- Tower serves the pane's built files from a new root-level static route; today dashboard assets
  are served only under `/workspace/<b64>/`. The route is not under `/__tower/` and does not
  collide with an existing route (the plan names it). The pane's entry is built under a stable
  file name, so the static `tower.html` refers to it by a relative URL.
- The left pane's terminal connects from `/`, from `/index.html`, and under a `/t/<tower>/`
  prefix: its socket path is built from the page's directory, not appended to the page's path
  (which at `/index.html` would give `/index.html/ws/terminal/…`).
- The left pane reads the Site Manager's state from the status the page already polls every
  5 s; it opens no event stream of its own, so the page keeps one.
- Two URL forms show one pane alone, in the style of `?fullscreen=1`, so another page can host
  either piece: `?pane=manager` shows only the Site Manager's terminal, and `?pane=tabs` only the
  right pane's tabs. Each hides the other column, the divider and the narrow-screen switch; any
  other value shows both panes.
- Accessible by keyboard and to assistive technology: the right pane's tabs are a tab list (arrow
  keys move between them, Enter or Space selects); the divider is a labelled separator that arrow
  keys move; on narrow screens the pane switch is a labelled control; a change in the Site
  Manager's state (not ready, failed, off) is announced through a live region as well as shown.

**R6. Nothing that exists is taken away.** Every action in the parity inventory works as today.
Every existing URL still works: `/`, `/index.html`, `/workspace/<b64>/`, `?tab=`, `?fullscreen=1`,
`/ide/`, the annotator. A person who never talks to the Site Manager, or who has it turned off,
loses nothing. Every test that covers today's page — the 7 unit-test files and the 4 Playwright
files — passes, unmodified except where a test must find the right pane inside the new layout.

**R7. Works through Codev Cloud's proxy** at `/t/<tower>/` as today's page does, within the
constraints in Constraints.

**R8. Useful with no cloud.** Nothing here needs a cloud connection.

### The management surface

Most of it exists; the role prompt names it. New:

- **Site status** (the Machine tab's source) in one call: `GET /api/site` and
  `afx site [--json]`. Named for the site so it is not confused with `afx manager`, the agent.
  Reports:
  - load averages (1, 5, 15 min) and CPU count;
  - memory: total, free as the OS reports it (labelled as such), fleet RSS, and RSS by workspace
    where it can be had;
  - disk: free and total for each volume that holds a known workspace, and the volume holding
    agent-farm directory, each listed once with the workspaces on it. Volumes are told apart by the
    device id of a path on them (`stat().dev`), since `statfs` gives no volume identity;
  - each workspace: running or not, its agents (architects, builders, shells), and its
    repository: git's `origin` URL, or none. A remote URL can carry a credential
    (`https://user:token@host/…`), so any userinfo is removed before the URL is returned, in the
    URL form and the scp form alike (`user@host:path` becomes `host:path`). Read without a
    network call;
  - the installed Codev version;
  - for each known harness (claude, codex, opencode): whether it is installed and whether it is
    signed in. This reuses `codev doctor`'s checks: they are moved into one module that doctor
    and Tower both call, with doctor's output unchanged, never a second detector. Where doctor
    does not check sign-in (opencode, which is multi-provider), it is reported as not checked.
    The checks start each CLI and wait up to 10 s, so Tower runs them off the request path,
    without blocking its event loop, at startup and then at most every 10 minutes, and reports
    when each was last checked;
  - the Site Manager's own state.
  It reports numbers, not verdicts: judging "short of disk" is the Site Manager's job, guided by
  its role prompt. The route sits behind Tower's local key like every non-public route; what it
  reveals (workspace paths, volume sizes) is what `/api/status` and `/health` already reveal to the
  same caller, locally or through the owner's cloud proxy.
- **Set up a workspace from a repository** in one command: `afx workspace setup <repo> [<dir>]` —
  clone, then launch (which adopts a repository without `codev/`). `<repo>` comes from an agent,
  which may be acting on mail, so the source is held to an allowlist: `https://…`, `ssh://…`, the
  scp form `user@host:path`, and an absolute local path. Refused before git runs: any remote-helper
  form (`<transport>::…`, `ext::` among them — it runs a command), any other scheme, and anything
  starting with `-`. The clone runs with no shell, in argument form with `--` before the source,
  and with git's allowed protocols restricted to those transports. The destination is `<dir>` if given, else `<siteManager.workspacesDir>/<repo
  name>` from machine config; with neither, it refuses and says how to set one. The derived
  `<repo name>` is the last component of the repository's path with any `.git` removed; it must
  be a single safe path component (no separator, not `.` or `..`), and the destination must
  resolve inside `workspacesDir`, or the command refuses and asks for `<dir>`. The destination
  must not exist at all — an existing directory, even an empty one, is refused — so the command
  only ever removes what it created itself. The new workspace appears on the landing page.
  Failures are
  reported, never dressed as success: a failed clone removes the destination it created and
  registers nothing; a clone that succeeds but fails to launch is left where it is, and the
  command exits non-zero naming the path and the launch error, so `afx workspace start <path>`
  can retry.
- **Tear down**: `afx workspace stop` (exists), then a separate, explicit removal,
  `afx workspace remove <workspace>` — see open point 5 for what it may delete, what it must
  refuse, and what happens to Tower's records. Without `--yes` it only reports what it would delete
  and anything that blocks it.
- **Contracts** shared by the CLI, the page and the VS Code extension. The plan fixes the exact
  JSON; the spec fixes what each carries:
  - *Site Manager state* (in `/api/status`, `/api/site` and `afx manager status --json`): `state`,
    one of `starting`, `running`, `not-ready`, `stopped`, `off`, `failed`; `harness`; `reason`
    (present for `not-ready`, `failed` and `off`, and for `running` whose readiness cannot be
    read; the text a person reads); `readinessKnown` (false for a harness with no screen profile,
    and for one whose screen the classifier cannot read); `address` (`manager`); `since` (when
    the state began); `terminalId` (the terminal the left pane connects to; null when there is
    none, as when `off` or `failed`).
  - *Site status* (`/api/site`, `afx site --json`): `load` (1, 5, 15 min) and `cpus`; `memory`
    (`total`, `free`, `fleetRss`, and `byWorkspace` where available); `volumes` (each with `free`,
    `total` and the workspaces on it); `workspaces` (each with `path`, `name`, `running`, its
    live agents — the agents Tower holds terminals for now, not persisted rows — and `repository`,
    the userinfo-free origin URL or null); `codevVersion`; `harnesses` (each with `name`,
    `installed`, `signedIn` as true, false or null when not checked, and `checkedAt`);
    `siteManager` (the state above). A metric that cannot be read is `null` with a `reason` beside it, never zero and
    never omitted.
  - *Address book machine-scope slot*: `address` (`manager`), `live`, `sendable` for this caller,
    and the state above; absent nothing else in the response changes.
- Shared resources are watched and advised on, not enforced: the Site Manager can see the machine
  is short of disk, memory or load, tell the architects, and decline to start more. No scheduler.

### The role prompt

`roles/site-manager.md`, shipped in the skeleton and resolvable with no workspace: an override at
`~/.codev/roles/site-manager.md`, then the package skeleton. Written into the home directory and
injected through the harness. It states the four responsibilities and the limits above; names the
commands (`afx site`, `afx status`, `afx workspace list|start|stop|setup|remove`, launch and
adopt, `codev init`, `codev doctor`, per-workspace `codev update`, how to check and upgrade the
installed Codev version, `afx send` with workspace-qualified addresses, `afx inbox`); says what to
ask the person before (removing a directory, stopping or restarting Tower, upgrading Codev, sending
a workspace's architect anything that changes its work); and says to keep notes in its home
directory. It is guidance, written so the harness can use judgment.

Our own instance gets no `codev/roles/site-manager.md`: the resolver never looks in a workspace for
this role, so such a copy would be dead. The skeleton copy is the one that ships.

### Delivery: two pull requests

As the issue suggests, the work lands as two pull requests, each shippable on its own:

1. **The Site Manager** — R1–R4, mailbox/gate behaviour, the management surface and the role
   prompt. It starts automatically with Tower. Useful from a plain terminal before the page
   exists: the person reaches it with `afx manager attach`, agents reach it with
   `afx send manager`, and today's landing page is unchanged in code (it shows the Site Manager's
   *not ready* notification through the notifications it already displays).
2. **The landing page** — R5–R7: the two panes (the agent left; the Home and Machine tabs
   right), narrow screens, the off and failed states, with today's landing-page tests passing.

R8 holds for both.

## Success Criteria

From the issue's "Done means", made testable, grouped by the pull request that delivers them.

### Pull request 1 — the Site Manager

- [ ] After `afx tower start`, a Site Manager starts automatically in machine scope, in
      `~/.agent-farm/site-manager/`; `afx status` shows it under the Tower; `afx manager attach`
      reaches its terminal — verified on claude and codex, and on opencode where installed.
- [ ] Launched in a fresh home directory, a harness that stops at its folder-trust prompt is
      reported by `afx status` and `afx manager status` as not ready, with
      `afx manager attach` as the remedy, and one notification reaches today's landing page;
      once answered it reports running.
- [ ] Asked "what is running here and how loaded is this machine", the Site Manager answers from
      `afx site`, including disk, each workspace's repository (never with a credential in it), the
      Codev version and which harnesses are installed and signed in.
- [ ] `afx manager start|stop|restart` move it between states as R1 says, are idempotent, and
      never leave two Site Managers.
- [ ] Asked to set up a workspace from a repository URL, it does (`afx workspace setup`), and the
      workspace appears in `afx workspace list` and on today's landing page. Asked to tear one
      down, it stops it and asks before removing the directory; removal refuses a directory with
      unsaved work unless forced.
- [ ] `afx send manager "…"` from an architect is delivered, or held with a reason; the Site
      Manager's reply (`afx send <workspace>:architect "…"`) reaches that architect with a header
      naming the Site Manager and a working reply line.
- [ ] `afx whoami` in its terminal reports type `site-manager`, name and address `manager`.
- [ ] Restarting Tower (in tests and the two-Tower harness, never the live Tower) reconnects the
      Site Manager to the same live process, with its conversation; no husk is reported for it; it
      is never listed as a workspace.
- [ ] When its harness process exits, Tower restarts it (resuming the conversation on Claude, with
      the session holder treating its own superseded shellper as its own).
- [ ] `manager` is refused as an explicit workspace name, an architect name and a builder or shell
      id; `afx://<tower>/manager` parses, formats and reads back; every other remote address
      still requires a workspace; `manager` read inside a workspace is never completed to
      `<workspace>:manager`.
- [ ] Existing installs migrate without losing any terminal, mail or architect record; a migrated
      database passes the same schema checks as a fresh one.
- [ ] No Tower started by the test helpers starts a real-harness Site Manager, whatever the
      ambient user config says.

### Pull request 2 — the landing page

- [ ] After `afx tower start` on a machine with two workspaces, opening Tower shows the Site
      Manager's terminal on the left and the Home tab (today's page) on the right — on claude and
      codex, and on opencode where installed.
- [ ] The Machine tab shows load, memory, disk by volume, the per-workspace figures, the Codev
      version and the harness lines from `/api/site`; Home's one-line summary links to it; the active tab is remembered per browser,
      with Home as the fallback.
- [ ] Always exactly two panes; no workspace is shown inside the page. Each workspace link opens
      where it opens today (its dashboard in another browser tab), and the workspace dashboard
      behaves exactly as before (its existing tests pass).
- [ ] Every action and link of today's landing page still works, locally and through the cloud
      proxy at `/t/<tower>/`; the 7 unit-test files and 4 Playwright files that cover it pass.
- [ ] A workspace set up by the Site Manager appears on the page without a reload.
- [ ] With the Site Manager configured off, or failing to start, the landing page is fully usable
      and the left pane says why.
- [ ] The tabs, the divider and the narrow-screen switch work by keyboard, and Site Manager state
      changes are announced.
- [ ] `?pane=manager` and `?pane=tabs` each show one pane alone.

## Constraints

### From the issue

- Do not rename "workspace", "architect" or "builder" anywhere.
- One Site Manager per Tower. Its remote address form is decided: `afx://<tower>/manager`.
- No permission matrix; a role prompt and sensible commands.
- Nothing may require a cloud connection.

### From Codev Cloud's proxy (the page is served at `/t/<tower>/…` with the cloud's CSP)

- Every URL relative — no absolute `/api/…`, no absolute asset paths (Vite `base: './'`).
- Same-origin only: no CDN, no external fonts, scripts or images.
- No `eval` or `new Function` in production (`script-src 'self' 'unsafe-inline'`).
- Fonts from files, not `data:` URLs (`font-src 'self'`); images may be `data:`.
- WebSockets to the same origin only.
- Same-origin iframes are allowed; Tower must not start sending a frame header that forbids its
  own pages framing each other.
- Nothing a browser asks for may be under `/__tower/`.
- No change on the cloud side is expected. If the build needs one, it goes to the architect before
  any workaround. These are checked on the cloud's staging environment when there is a build.

### From the system

- Mailbox-first delivery (Spec 1313): every message to or from the Site Manager goes through the
  mailbox and render gate and takes the per-terminal submit lock; nothing writes its PTY directly.
- Server/client isolation (#1189): the address grammar change lives in codev-sdk/codev-types and
  keeps the sdk free of runtime dependencies.
- Framework files resolve at runtime; the role ships in `codev-skeleton/`.
- `global.db` changes are by migration only, and a fresh install's schema must equal a migrated
  one's.
- Native Windows: the change touches process spawning, paths and Tower lifecycle, so the PR
  dispatches the on-demand Windows workflow. The home directory and disk reporting must work on
  Windows.

### From the architect, for this build

- Never restart or stop the live Tower. Restart and reconnect behaviour is proven in tests and the
  two-Tower harness.
- The full test suite at most once per phase, and not above load 12.
- UI work is verified in a browser with Playwright before it is called done.

### Out of scope

- Anything on the cloud side, and anything that spans more than one machine.
- Delivering to `manager` across Towers, and the Site Manager sending across Towers (the peer
  contract is not revised in this project).
- Enforcing limits between workspaces; a scheduler across workspaces.
- Renaming workspace, architect or builder.
- Showing a workspace inside the landing page, and any change to the workspace dashboard's `App`
  or behaviour (owner's ruling at spec review).
- Moving the landing page into `apps/web` and retiring `tower.html` (a possible later cleanup).
- New landing-page actions for setup or removal (the Site Manager does those).
- Machine-level tabs beyond Home and Machine; the tab bar leaves room for them later.

## Assumptions

- An idle harness session costs memory but no model usage until it is sent a turn, so starting the
  Site Manager with Tower is cheap on quota.
- Node's `fs.statfs` is available on every supported platform (Codev requires Node ≥ 22; `statfs`
  arrived in 18.15).
- The person's harness login is per user, not per directory, so a harness signed in for architects
  is signed in for the Site Manager. A first launch in a new directory may show the harness's own
  folder-trust prompt once.
- #1214 (architect identity hardening) is not a prerequisite; the Site Manager's identity follows
  today's env-var trust model and will inherit whatever #1214 lands.

## Solution Approaches

The issue's open points are the design's real choices. Each is answered with the options
considered and a recommendation; numbering follows the issue. Open point 3 (how an embedded
dashboard avoids a second architect pane) no longer arises: the owner ruled that no workspace is
shown inside the page.

### Open point 1 — Scope in the data model

**Option A: nullable `workspace_path` plus a new `type` (recommended).** `terminal_sessions` gains
type `site-manager` and a nullable `workspace_path` by table-rebuild migration; NULL means machine
scope. `mailbox.workspace_path` becomes nullable the same way, so mail to the Site Manager is
addressed in machine scope. Its identity and resumable conversation id live in a one-row table of
its own (the architect table's counterpart), not in `architect`.

- Pros: the husk sweep's registered set reads the table by shellper pid alone, so it protects the
  Site Manager with no new code. The consumers that must not see it query
  `WHERE workspace_path = ?`, which never matches NULL. Only the few whole-table readers
  that treat the column as a workspace (`getAllKnownWorkspacePaths`, whoami's running list, the
  builder lookup, Windows path canonicalization) need an explicit filter, and they are few enough
  to enumerate and test one by one. The audit names both `getAllKnownWorkspacePaths` and the
  filtered `getKnownWorkspacePaths`.
- Machine-scope branches are needed where a consumer must see the row and today treats its
  workspace as required. The startup reconcile is one: it calls `fs.existsSync(workspace_path)`
  and `isTemporaryWorkspace` on every row, and for a missing workspace it kills the shellper and
  deletes the row — so without its own branch a NULL row would be killed on every Tower start.
  The two reconnect-restart paths (the reconcile's and the on-the-fly one) are the others: they
  build restart options only for `type === 'architect'`, from that workspace's config. Each needs
  an explicit machine-scope branch, and test 2 proves the reconcile one. The session holder needs
  its own machine-scope identity in any option (R1).
- The same property cuts the other way for the mailbox: its drain, counts, supersede and dismiss
  queries are all `WHERE workspace_path = ?`, which would silently never match the Site
  Manager's machine-scope rows. Every mailbox path must therefore match machine scope explicitly
  (see the mailbox requirement and its risk row).
- Cons: two table rebuilds (`terminal_sessions`, `mailbox`); the row types change to
  `string | null`, which the compiler checks only where typed rows are used (raw-SQL casts must be
  found by audit). An older Tower started on a migrated database drops the Site Manager's row (it
  reads as a missing workspace) — degraded, not corrupted.
- Risk: medium, concentrated in the migration and the audit, both testable.

**Option B: a table of its own for the Site Manager's terminal.** No change to `terminal_sessions`.

- Pros: no existing consumer can see it, so nothing can list it as a workspace.
- Cons: every consumer that must see it needs new code — reconcile, the husk sweep (miss it and
  Tower reaps the Site Manager as a husk: a silent destructive failure), process census, the render
  gate's command seam, `afx attach`. Two parallel persistence paths for one kind of thing, which is
  where drift comes from. Mail still needs a machine scope, so `mailbox` changes anyway.
- Risk: medium-high; the failure mode is the dangerous one.

**Option C: a sentinel path** (e.g. the home directory as `workspace_path`). Rejected: the
reconcile would keep it, `getAllKnownWorkspacePaths` would list it on the landing page, and it
would be launchable and addressable as a workspace.

### Open point 2 — Landing page: move into `apps/web`, or stay a template

Re-checked after the owner's ruling. The issue's case for moving the page into `apps/web` rested
partly on embedding workspaces, which is gone. What remains is reusing `Terminal` for the left
pane, and getting off a 2,300-line inline script — a cleanup the owner did not ask for.

- **Option A: today's page stays, and gains a left pane built from `apps/web` (recommended).**
  `tower.html` remains the page at `/`. It gains a two-pane frame with a divider, and its left
  column mounts a small Site Manager pane built from `apps/web` (the shared `Terminal` plus the
  pane's states and Start button), loaded as a same-origin script. The right column is today's
  page as the Home tab, beside a plain Machine tab, under a plain tab bar. The shared `Terminal`
  gains only an opt-out for image paste, defaulting to today's behaviour. Why: it reuses the one terminal
  component Codev has without porting 2,300 lines, and every existing landing-page test stays
  valid as it is.
  Cost: two UI techniques side by side on one page, and the inline script stays (moving it into
  `apps/web` can be a later, separate cleanup).
- Option B: move the whole page into `apps/web` and retire `tower.html` (the previous
  recommendation). Now buys only the cleanup, at the price of the largest piece of work and the
  highest regression risk: every action ported to React and seven test files re-expressed.
- Option C: a new `apps/web` page with today's page inside a frame as the right pane. No port,
  but today's page then runs in a frame: logout and Codev Cloud sign-in navigate the frame instead
  of the window, notification permission is asked from a frame, and the Playwright tests must
  reach into it. More moving parts than A for the same result.
- Option D: write a terminal client into `tower.html` by hand. Rejected: it duplicates `Terminal`
  (socket protocol, resize, reconnect, mobile handling).

### Open point 4 — Start with Tower or on first use; a machine with no harness signed in

Confirmed by the owner at the first spec review: it starts automatically, in both pull requests.

- **Option A: start with Tower, on by default, with a machine config switch to turn it off
  (decided).** Mail sent to `manager` by an agent finds it running whether or not anyone has
  opened the page; idle it costs memory, not quota. Tower's own start never waits on it or fails
  because of it. A harness that is not installed or not usable leaves Tower running, with the
  reason in `afx status`, `afx manager status` and (pull request 2) the left pane. A harness that
  stops at a folder-trust or sign-in prompt is reported as *not ready* with the remedy
  (`afx manager attach`) and one notification, so in pull request 1, before the page shows its
  terminal, nobody is left with a silently stuck agent (R1). Test and CI Towers never start a
  real harness unless a test turns one on.
- Option B: start on first open of the landing page. Saves memory on headless machines, but mail
  sent before anyone opens the page waits `no-live-pty`, and the agent other agents ask about the
  machine is absent exactly on the machines nobody watches.

### Open point 5 — What "remove a workspace" may delete, and what it must refuse

**Recommended rules for `afx workspace remove <workspace>`:**

- **What it may delete:** the workspace's directory tree, including its `.builders/` worktrees.
  Symbolic links inside the tree are removed as links; deletion never follows one out of the tree.
  *Architect's ruling, 2 Dec 2026:* on Windows too, symlinks and junctions are links, removed as
  links and never followed (runnable worktrees and pnpm make junctions, so refusing them refused
  every ordinary Windows workspace). The dry-run report lists the links it will remove, with their
  targets, before `--yes`.
- **Tower's records**, purged only after the tree is gone: the workspace's registry entry (it
  leaves Recent), its architect and builder records, its terminal-session rows (none remain after
  a stop), file tabs, cron task state and peer grants. Held mail addressed to its agents is
  dismissed (kept as history, never delivered); delivered mail history is kept. Nothing is left
  that could later resolve to an agent of the removed workspace.
  *Architect's ruling, 2 Dec 2026:* mail its agents sent that has not left yet is cancelled the
  same way (dismissed, an existing end state, kept as history and never sent): messages waiting
  at this Tower for another Tower (through the outbox; one whose relay call is in flight is left
  to its answer and named) and delayed sends not yet due. The dry run counts both. No new state,
  schema change or peer-contract change.
- **Refused always, no flag overrides:**
  - a target that is not a workspace Tower knows (builder worktrees are not targets; `afx cleanup`
    owns those);
  - a workspace that is running — any live terminal Tower holds for it, any terminal-session row
    for it, or any process Tower knows it started for it. Removal never assumes a stop left nothing
    behind: if anything remains after `afx workspace stop`, it is refused as running and the
    report lists what remains;
  - a target that is itself a symbolic link;
  - after resolving the real path: the home directory, a filesystem root, the Site Manager's
    home, the agent-farm directory or anything inside it;
  - a target that contains another known workspace (other than its own builder worktrees), or
    lies inside one;
  - a tree that contains a mount point (an entry on a different device from the workspace root):
    deletion never crosses a filesystem boundary, and the report names each one found;
  - *(architect's ruling, 2 Dec 2026, replacing "on Windows, a junction or other reparse point")*
    an entry whose kind cannot be determined: on Windows a reparse point that is not a symlink or
    junction (a mounted volume, a cloud placeholder, any other type), a link whose target cannot
    be read, or an entry whose stat fails. It is refused, never guessed at. Volume mount points
    stay refused.
  - *(architect's ruling, 2 Dec 2026)* a target that holds its repository's common git directory
    while a linked worktree of that repository (one git does not mark prunable) lies outside the
    target: deleting the target would leave that checkout on disk without its git data, and a
    workspace Tower knows there broken with its records intact. The nesting check above compares
    filesystem ancestry only, so it does not see this. The report names each outside worktree and
    says to remove it first (`git worktree remove`, or `afx workspace remove` if it is a workspace
    Tower knows). Builder worktrees inside the tree are unaffected, and a target that is itself a
    linked worktree (its main checkout elsewhere) is not refused for this.
  - *(architect's ruling, 2 Dec 2026)* a path whose existence cannot be checked: only ENOENT and
    ENOTDIR mean missing. Any other error from the existence check (of a worktree, a submodule's
    git entry, or the argument read as a path) is a refusal naming the path and its code, never
    read as missing.
- **Refused unless `--force`** — unsaved work, judged from local state only (it does not fetch,
  and its report says so):
  - uncommitted changes or untracked (not ignored) files;
  - stashes;
  - commits reachable from any local branch, or from a detached HEAD, that are not reachable from
    any remote-tracking ref known locally — so a repository with no remote counts every commit as
    unsaved;
  - each of the above in any of its builder worktrees and initialized submodules;
  - a directory that is not a git repository, or any git inspection that fails: work that cannot
    be checked counts as unsaved.
- **Dry run by default:** without `--yes` it deletes nothing; it reports what it would delete
  (including a summary of git-ignored files, which are not counted as work) and every refusal.
  The role prompt has the Site Manager show that report to the person and ask before running it
  with `--yes`.
- **Checked at the moment of deletion:** with `--yes`, every check above runs again immediately
  before deleting; an earlier dry run is never trusted.
- **Partial failure is reported, not hidden:** if deletion fails part-way, the command exits
  non-zero, lists what remains, and keeps Tower's records, so the workspace stays visible (and
  shows as missing if its directory is gone).

## Open Questions

### Critical (blocks progress)

- None. Open points 1, 2, 4 and 5 were decided at spec-approval with the recommendations above;
  open point 3 no longer arises.

### Important (shapes design)

- Command and route names: `afx manager start|stop|restart|status|attach` (the agent),
  `afx site [--json]` and `GET /api/site` (the machine's status; named apart from the agent after
  review), `afx workspace setup`, `afx workspace remove`, and the config keys `siteManager.enabled`, `siteManager.workspacesDir`, `shell.siteManager`,
  `shell.siteManagerHarness`. Proposed here so the plan need not re-decide them; the owner may
  rename them at spec-approval.
- Whether `manager` being reserved should also refuse an *existing* explicit workspace name
  `manager` at Tower start (this spec keeps it working in the workspace position and only blocks
  new uses).

### Nice-to-know (optimization)

- Whether an idle opencode session also costs no model usage (verified for claude and codex
  behaviour only).
- Whether macOS "free" memory should be supplemented with available memory (free + inactive) — the
  OS figure understates what is usable.
- Whether the VS Code Tower view (#1566) should show the Site Manager. Not in this project.
- Whether `<repo>` should also accept `owner/repo` shorthand via `gh`. Not in this project.

## Test Scenarios

Automated tests use a stub harness (a scripted fake agent) for lifecycle and delivery; real
harnesses are exercised by hand for acceptance (claude and codex; opencode where installed).

### Machine-scope session

1. Fresh Tower start with the Site Manager enabled: one site-manager terminal exists in machine
   scope, cwd is its home directory (created if missing), role file written there.
2. Tower restart (test Tower / two-Tower harness): the same shellper and process are reconnected;
   no second Site Manager is started; the husk preview reports nothing for it.
3. Harness exits: Tower restarts it; on Claude with a stored conversation id, the restart resumes
   it; a crash loop stops restarting as architects do.
4. Configured off: Tower starts, no Site Manager; `afx manager start` starts one for the session.
   Configured off with a persisted live session: Tower stops it, removes its row, reports *off*,
   and keeps its identity record.
4a. Not ready: a stub harness that shows a trust-style prompt and never reaches its
    ready prompt is reported *not ready* after the grace period by `afx status`,
    `afx manager status` and `/api/status`, with one notification broadcast; when the stub then
    shows its ready prompt, the state becomes running. The classification is also checked against
    recorded real screens of the claude and codex folder-trust and sign-in prompts, and a stub that
    boots slowly but within the grace period raises no notification. A screen the classifier
    cannot read (`no-region-end`, including the recorded codex 0.167 ready prompt) past the grace
    period is reported *running*, readiness not known, with the classifier's reason, and raises
    no notification.
4b. Lifecycle: `afx manager stop`, `start` and `restart` move through the states of R1; Start on a
    live Site Manager and Stop on a stopped one succeed and change nothing; two concurrent starts
    (CLI and Tower's own, or two requests) leave exactly one; each command exits non-zero with a
    reason when Tower is down or the start fails.
4c. Mail to a *not ready* Site Manager is held, and the sender's held response and the held-mail
    notice say it is not ready.
5. Harness missing or retired: Tower starts and serves; `afx manager status`, `/api/status` and the
   left pane give the reason.
6. It never appears in `getAllKnownWorkspacePaths`, `/api/workspaces`, `/api/status`'s
   workspaces, whoami's running workspaces, `afx workspace list`'s workspace rows, or the landing
   page's workspace lists.
7. Migration: a v21 database with architect, builder and shell sessions and held mail migrates;
   every row survives; the migrated schema equals a fresh install's; the CHECK accepts the new type
   and still rejects unknown types.
8. Windows: home directory, spawn, reconnect and `/api/site`'s volumes (told apart by device id
   there too) work on the Windows workflow.

### Identity and addressing

9. `afx whoami` in its terminal: type `site-manager`, name and address `manager`, exit 0; with
   both identity variables set: error; with neither: today's behaviour.
10. Address grammar: `manager` → `site-manager`; `afx://t/manager` and `afx://o@t/manager` parse,
    format back to the same text and compare equal to themselves; `afx://t/` and
    `afx://t/architect` still fail `REMOTE_NO_WORKSPACE`; `afx://t/manager:architect` refused as a
    reserved workspace; completing `manager` for a reader in workspace `codev` leaves it
    workspace-less; sending to `codev:manager` is refused with "the Site Manager belongs to no
    workspace; address it as `manager`".
11. Reservation: `afx workspace name manager`, adding an architect named `manager`, and a builder
    or shell id `manager` are refused with a message naming the reservation.
12. `afx send manager` from an architect, a builder, and a shell in no workspace: delivered onto a
    clean prompt, or held `busy` / `no-live-pty` with a reason; a message held while it is busy
    drains once the prompt clears; held mail drains after a respawn; held counts, supersede,
    dismiss and `afx inbox` all see machine-scope rows (a test per mailbox path).
13. From the Site Manager: `afx send codev:architect "…"` delivered with a Site Manager header and
    `afx send manager` reply line; bare `afx send architect` refused with "name the workspace".
14. `afx send afx://<other-tower>/manager` refused as not yet deliverable; `afx://<this-tower>/manager`
    delivered locally.
15. `afx inbox` in its terminal lists only its own mail.
15a. The address book carries the machine-scope slot (address `manager`, live, sendable) and its
    workspaces and agent kinds are unchanged; `afx workspace list` shows `manager` apart from the
    workspace rows.
15b. Session holder: a stored conversation id held by the Site Manager's own superseded shellper
    is reclaimed and resumed; held by any other process, it is left alone and a fresh id minted.

### Management surface

16. `afx site --json` and `GET /api/site` carry the contract fields; an unreadable metric is
    `null` with a reason; loads, CPU count, memory, fleet RSS, disk per volume
    (two workspaces on one volume listed once, by device id), workspaces and agents, Site Manager
    state; the route refuses a request without the key.
16a. Each workspace's repository: the origin URL, or null with no origin; userinfo is stripped
    from `https://user:token@host/…`, `ssh://user@host/…` and `user@host:path`, and a token never
    appears anywhere in the response. The Codev version is reported. Harness lines come from the
    shared doctor checks (a stub CLI that is installed and signed in, one installed and not signed
    in, one missing); `codev doctor`'s output is unchanged; a slow check does not delay the route.
17. `afx workspace setup <local bare repo>`: cloned into the given dir, launched, adopted when it
    has no `codev/`; refuses `ext::sh -c …`, another `<transport>::` form, an unlisted scheme and a
    source starting with `-`, before git runs; refuses an existing non-empty destination; refuses with no `<dir>` and no
    `siteManager.workspacesDir`; refuses an existing empty destination; refuses a repository whose
    derived name is not a safe single component or resolves outside `workspacesDir`; a failing
    clone leaves no directory and no registry entry; a
    clone whose launch fails stays, exit non-zero, with the path and error.
18. `afx workspace remove`: dry run by default; refuses a running workspace (including one whose
    stop left a terminal row or process behind, listed in the report), an unknown path, a
    symlinked target, a tree holding a mount point or an entry whose kind cannot be determined
    (architect's ruling, 2 Dec 2026: Windows junctions and symlinks are removed as links, listed
    with their targets in the dry run, and a Windows-gated test shows a junction and a directory
    symlink leading out of the tree removed with their target folder untouched), home, root, the Site
    Manager's home, the agent-farm directory, a directory containing
    or inside another workspace; refuses uncommitted / untracked / stashed / unpushed work (no
    remote; branch ahead of its remote-tracking ref; detached HEAD) in the workspace, a builder
    worktree or a submodule unless `--force`; refuses a non-git directory unless `--force`; with
    `--yes` re-checks, deletes the tree, then purges its records and dismisses its held mail; a
    deletion failing part-way exits non-zero and keeps the records.

### Landing page (Playwright, against a test Tower)

19. Two panes: the Site Manager's terminal left, the tabs right with Home first; the divider drags
    and is remembered across reload; the page holds one event stream; two browser tabs on the page both attach to the one Site Manager
    terminal and both see its output.
19a. Tabs: Machine shows `/api/site`'s load, memory, disks by volume and per-workspace figures,
    an unreadable figure as unavailable with its reason; Home's summary line links to Machine; the
    active tab survives reload; malformed storage or an unknown remembered tab falls back to Home;
    a test-only third tab registered the way a future one would be appears without other changes
    to the page; the Machine tab shows the Codev version and harness lines, refreshes while shown
    and stops while the browser tab is hidden.
20. Today's landing-page tests pass (the 7 unit-test files and 4 Playwright files), plus one
    Playwright check per parity-inventory action not already covered.
21. A workspace's links open where they do today (dashboard in a new browser tab, `?fullscreen=1`
    terminal links, Open IDE); nothing opens inside the page.
22. Keyboard and assistive technology: the tabs move by arrow keys and select by Enter or Space;
    the divider moves by arrow keys; the narrow-screen pane
    switch is reachable and labelled; a Site Manager state change is announced (accessibility-tree
    check).
23. Narrow viewport: one pane at a time with a switch.
24. Site Manager off / failed / stopped / not ready: the left pane shows the state; for off,
    failed and stopped the reason (where there is one) and Start; Stop and Restart while live; the
    right pane works.
24a. `?pane=manager` shows only the terminal and `?pane=tabs` only the tabs, with no divider or
    pane switch; an unknown value shows both panes.
25. `/`, `/index.html`, `/workspace/<b64>/`, `?tab=`, `?fullscreen=1`, `/ide/` and the annotator
    still work; the left pane's terminal connects from both `/` and `/index.html`.
26. Served under a `/t/<tower>/` prefix (a local proxy stand-in): every request the page makes,
    including the left pane's script (from its root-level static route) and its terminal socket,
    is relative and succeeds; no request
    under `/__tower/`; no `eval`/`new Function` in the pane's bundle; no `data:` fonts.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The startup reconcile reads the NULL workspace as missing and kills the Site Manager on every Tower start | High without its branch | High | Explicit machine-scope branch in the reconcile and both reconnect-restart paths (open point 1); test 2 |
| A whole-table reader treats a NULL `workspace_path` as a workspace and crashes or lists it | Medium | High | Enumerate every `terminal_sessions`/`mailbox` reader; filter explicitly; a test per reader with a Site Manager row present |
| Mail to the Site Manager is accepted but never drained, because a mailbox query uses `workspace_path = ?` | Medium | High | Requirement that every mailbox path matches machine scope explicitly; a test per path (test 12) |
| Table-rebuild migrations lose or reshape rows on existing installs | Low | High | Migration tests from a populated v21 database; fresh-vs-migrated schema equality test |
| Adding the two-pane frame to today's page breaks one of its behaviours | Low | High | The right column is today's page unchanged; its 11 test files keep running; a Playwright check per parity action |
| The left pane's script and today's inline script interfere (globals, styles, key handling) | Medium | Medium | The pane is self-contained and mounted into its own element; its styles are scoped; tests 19 and 26 |
| Through the cloud proxy, the new page breaks a CSP rule or an absolute URL slips in | Medium | Medium | Prefix-served Playwright test; bundle scan for `eval`/`new Function`/`data:` fonts; staging check by the architect |
| The Site Manager starts in every test Tower (spawning a real harness) | Medium | Medium | Requirement (R1): test-helper Towers never start a real-harness Site Manager whatever the user config says; tests turn it on with a stub harness |
| A resuming Site Manager loops on a colliding `--resume` or is misread as foreign by the session holder (#1224) | Medium | Medium | Machine-scope identity for the session holder (R1); test 15b |
| `completeAddress`/`tryFormatAddress` mishandle a workspace-less address | Medium | High | The grammar revision covers parse, complete, format and compare (R3); test 10 |
| Harness folder-trust prompt on first launch in the non-repo home | High | Low | *Not ready* state, status remedy and one notification in PR 1; visible in the left pane in PR 2; answered once |
| An agent misuses removal and deletes work | Low | High | Dry run by default, hard refusals no flag overrides, `--force` only for unsaved work, re-check at deletion time, role prompt asks first |
| `afx workspace setup` is handed a source that makes git run a command (`ext::`, an option-like argument) | Medium | High | Transport allowlist, refusal before git runs, no shell, `--`, restricted git protocols; test 17 |
| Work pushed nowhere is judged "pushed" from a stale remote-tracking ref | Low | Medium | Stated in the report (local refs, not fetched); the person is asked before `--yes` |
| Identity spoofing: any process can set the Site Manager env var | Low | Medium | Same trust model as architects today; inherits #1214 |
| Older Tower on a migrated database | Low | Low | It drops the Site Manager's row (reads as a missing workspace); documented |
| A folder-trust or sign-in prompt is misread as a ready prompt, or the reverse | Medium | Medium | Same screen classification as the render gate, checked against recorded real prompt screens (test 4a); a harness with no profile reports "readiness not known" rather than guessing |
| Mail to an opencode Site Manager holds `no-profile` | Medium (on opencode) | Medium | Existing limitation shared with opencode architects; out of scope; documented |
| Mail to a codex Site Manager is held: the render gate cannot find the end of codex's composer since its status line changed (#1858) | High (on codex, until #1858 lands) | Medium | Known limit, shared with every codex agent; fixed in #1858's own BUGFIX, not here. Its readiness reads *unknown*, not *not ready*, so no false notification; start, attach, whoami, restart and reconnect are verified on codex |
| An unwatched codex Site Manager stops on codex's "Update available" launch dialog | High (on codex, whenever a newer codex exists) | Medium | Known limit beside #1858. The classifier reads the dialog `no-region-end` (at 80x24, 110x32 and 120x36), so it is *unknown*: no notification, and nothing is ever typed into it (a recorded fixture pins the reading). No launch argument suppresses it: with `-c check_for_update_on_startup=false` codex 0.167.0 still showed it (A/B, phase 4). Tower-started codex architects and builders meet the same dialog today; that is its own issue |
| An attach from a terminal not 80x24 resizes the session behind Tower's screen mirror, and mail then holds | High (any attach from a larger terminal), before phase 4 | Medium | Measured on claude: the mirror left at 80x24 read `busy:no-region-end` from the first turn after the resize. `afx manager attach` and `afx attach` now resize through Tower; any other client that resizes a shellper directly is a follow-up issue |

## References

- Issue #2041 (this brief).
- Spec 1940 (address grammar), Spec 1967 (Tower-to-Tower messaging), Spec 1313 (mailbox-first
  delivery), Spec 1595 (agent attention states), Spec 1134 (whoami), Spec 755/786 (multiple
  architects), Spec 1658 (Windows native).
- Issues #1214 (architect identity hardening), #1227 (husk sweep), #1338 (retired harnesses),
  #1566 and #1963 (VS Code Tower and Cockpit views), #430, #234, #1599, #1914.
- `codev/resources/arch.md` — Agent Farm Internals, Invariants & Constraints.
