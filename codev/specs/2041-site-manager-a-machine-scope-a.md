# Specification: Site Manager — a machine-scope agent in Tower, and a two-pane Tower landing page

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue: #2041. The issue is the whole brief (it came from the owner through the Codev Cloud
architect); this spec adds no scope beyond it. Its five "open points" are answered below with a
recommendation each, for the owner to decide at spec-approval.

**The shape, in two sentences.** The Site Manager is an agent that belongs to the machine, not to
a workspace: it runs in its own directory, `~/.agent-farm/site-manager/`, and starts automatically
with Tower. Tower's page is the agent on the left and the displays on the right — Home, or any
workspace opened in place — always two panes, never three.

## Vocabulary

Settled by the owner, used throughout:

- **site** — a machine with its Tower.
- **Site Manager** — the one agent of a site, tied to no workspace.
- Architect, builder, Tower and workspace keep their meanings. "Workspace" is not renamed
  anywhere in this project.
- **machine scope** — this spec's name for "belongs to the site, not to a workspace". It is a
  property of a terminal, a mail row or an identity; it is never a path.

## Problem Statement

Every agent in Tower today belongs to a workspace. Nothing on a machine is responsible for the
machine itself: creating, adopting, starting, stopping and removing workspaces; watching the disk,
memory and load the workspaces share; keeping Codev installed and each harness signed in; being the
one agent that other agents and the person can ask about the machine.

Today the person does these by hand, from a terminal or from Tower's landing page, and an
architect that wants to know whether the machine can take another builder has no one to ask. The
landing page itself is a list of links: opening a workspace's dashboard leaves the page for a new
browser tab, and there is no conversational surface for the machine at all.

Affected: the person who owns the machine (the primary user), architects and builders on the
machine (who gain an agent to ask), and Codev Cloud users who reach the landing page through the
cloud's proxy at `/t/<tower>/`.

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

### Workspace dashboard

- `apps/web` (React 19, Vite 6, `base: './'`) builds to `apps/web/dist`, copied into
  `packages/codev/dashboard-dist`, served at `/workspace/<base64url(path)>/` with the key injected
  before `</head>`.
- It has a `SplitPane` (architect terminal left, tabs right) that can already collapse either pane,
  and a single-pane layout (`MobileLayout`) in which every tab, architects included, sits in one
  tab bar. `App` picks the single-pane layout by a `max-width: 768px` media query, which inside an
  iframe measures the iframe, not the browser window.
- In the single-pane layout the tab order is Work, Decisions, Analytics, Team, then architects,
  builders and shells, and Work is selected on open (`?tab=architect` deep-links to the
  architect). It has none of the desktop header: no held-mail indicator (Spec 1313/1967) and no
  version. Closing a sibling architect's tab there goes straight to the generic tab close; the
  desktop layout routes it through the remove-architect confirmation (Spec 786). `Terminal`'s own
  mobile-only behaviour (the virtual keyboard) keys on the window width, not on the layout.
- `Terminal` needs only a `wsPath`. `App` is not reusable as it stands: `getApiBase()` returns
  `./`, the terminal socket path is built from `location.pathname`, and it sets `document.title`.
- Tower accepts a terminal socket that is not under a workspace: `/ws/terminal/:id`.
- Each dashboard document holds one server-sent-events stream (`useSSE` shares one per document
  because HTTP/1.1 browsers allow six connections per origin, and Tower serves HTTP/1.1). An
  iframe is its own document, so each embedded dashboard would hold its own stream, and an
  iframe's `document.hidden` follows the browser tab, not whether the iframe is shown.
- `SplitPane` keeps its split in component state only; remembering it per browser is new.
- Tower sends no `X-Frame-Options` or `frame-ancestors` header, so a same-origin iframe of a
  dashboard can load.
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

**Its directory.** The Site Manager runs in `~/.agent-farm/site-manager/`, a directory of its own
that is not a repository. It is the agent's working directory and holds its role file and any
notes it keeps; Tower creates it if missing. **It starts automatically** with Tower, in both pull
requests. **The page** is the agent on the left and the displays on the right.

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
- It has a home directory that is not a repository: `~/.agent-farm/site-manager/`. It is its
  working directory and holds its role file and any notes it keeps. Tower creates it if missing.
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
  after each launch, using the same per-harness screen classification the render gate uses. Until
  it appears the Site Manager is *starting*; if it has not appeared within a grace period, it is
  *not ready*, and:
  - `afx status` and `afx manager status` say it has not reached its ready prompt — often a
    folder-trust or sign-in prompt in its terminal — and to run `afx manager attach` to answer it;
  - `/api/status` carries the state, and Tower broadcasts one notification saying the same, which
    today's landing page already shows as a toast and browser notification (so pull request 1
    needs no page change for it);
  - mail to it is held with the existing reason, as for any agent not at a clean prompt.
  Once a ready prompt is seen it is *running*. For a harness with no screen profile (opencode) the
  state cannot be read, and status says "running (readiness not known)" rather than guessing.
  With the landing page of pull request 2 the prompt is simply visible in the left pane.
  - The word is *not ready*, not "waiting", so it is not confused with Spec 1595's
    `needs-input` ("Waiting on input"), which the Site Manager does not have.
  - The state is launch-scoped: it covers the first prompt after each launch. A harness that
    re-prompts later in its life (an expired sign-in) is covered by what covers any agent: mail to
    it is held and the held-mail notice reaches its senders.
  - A cold boot also shows screens that are not a ready prompt, so the grace period is set from
    measured cold-start times of each supported harness, with margin, not from trust screens
    alone (the plan fixes the figure; at most a minute). A slow boot must not raise the
    notification.
- A person can start, stop and restart it from the landing page and from `afx manager
  start|stop|restart|status`, and attach a terminal to it with `afx manager attach` (as
  `afx attach` does for a builder; detaching leaves it running). Stopping it lasts until it is started again or Tower next
  starts with it enabled.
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
- Its role is injected through the harness's own role injection. Nothing it needs to function is
  Claude-only. Claude-only extras are optional for it as for architects. In this project it uses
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
- Always exactly two panes, on every tab (on a narrow screen, the same two shown one at a time;
  see below). Left: the Site Manager's terminal, on every tab; it never
  collapses by itself. Right: the display — Home, or a workspace. There is never a third column. A
  draggable divider between the two, its position remembered per browser.
- Right pane, first tab **Home** (always present, not closable): everything today's page has
  (parity inventory above) plus a small **machine** panel fed by the site status route.
- A tab for each workspace the person opens: that workspace's dashboard, in place. Today's "Open"
  (Overview) opens the in-place tab; opening in a new browser tab stays available beside it, and
  opens the full dashboard (`/workspace/<b64>/`, unchanged). Open workspace tabs and the active tab
  are remembered per browser.
- An embedded workspace brings no second left pane. The landing page embeds the dashboard with an
  embedded query flag (`?embedded=1`), which selects the dashboard's existing single-pane layout at any width
  (open point 3). The right side then reads: workspace tabs across the top, and within the open
  workspace its own tab bar with its architect first and selected on open, then its other tabs. In
  embedded mode the single-pane layout also:
  - puts the architects first in its tab bar and selects the architect on open (`main`, or the one
    a `?tab=` deep link names);
  - keeps the desktop header's held-mail indicator (and version) — the one thing the single-pane
    layout lacks that a wide screen needs, so nothing is lost by embedding;
  - closes a sibling architect's tab through the same remove-architect confirmation the desktop
    layout uses;
  - leaves `Terminal`'s mobile-only behaviour (the virtual keyboard) tied to the window width and
    touch, not to the flag.
  No third layout is introduced. `/workspace/<b64>/` without the flag is unchanged at every width.
- Only the active workspace tab is live. Switching away from a workspace tab unloads its
  dashboard; switching back loads it again, and its terminals replay from Tower's buffer exactly
  as on a page reload. Remembered tabs are a list, not live documents. So, however many workspace
  tabs are open, the page holds its own connections plus at most one embedded dashboard's — Home,
  its event stream, its status poll and every terminal socket keep working. Switching workspace
  tabs therefore costs a dashboard load; that is the price of staying inside the browser's
  per-origin connection limit.
- Remembered state never breaks the page. Unreadable or malformed browser storage is ignored and
  replaced. A remembered tab for a workspace Tower no longer knows (removed) is dropped on load.
  A tab for a workspace that is not running (stopped before or while open) shows that it is not
  running, with Start and Close, instead of the dashboard. Home is always present and usable.
- Narrow screens (below the dashboard's 768 px breakpoint): one pane at a time with a switch
  between "Site Manager" and the tabs, as the dashboard's mobile layout does.
- The left pane's states: starting, running and not ready (all three show the
  terminal, so a folder-trust or sign-in prompt is answered right there), off by configuration
  (says so and how to turn it on, with a Start button for this session), failed (the reason, and a
  Start button). In every state the right pane works fully.
- Each terminal link keeps `?fullscreen=1` for a single terminal in its own browser tab.
- Accessible by keyboard and to assistive technology, at least to the dashboard's standard: the
  top-level tabs are a tab list (arrow keys move between tabs, Enter or Space selects, a
  workspace tab's close is reachable); the divider is a labelled separator that arrow keys move;
  on narrow screens the pane switch is a labelled control; selecting a tab moves focus into its
  content; a change in the Site Manager's state (not ready, failed, off) is announced through a
  live region as well as shown.

**R6. Nothing that exists is taken away.** Every action in the parity inventory exists on Home and
behaves as today. Every existing URL still works: `/workspace/<b64>/`, `?tab=`, `?fullscreen=1`,
`/ide/`, the annotator, `/index.html`. A person who never talks to the Site Manager, or who has it
turned off, loses nothing.

Every behaviour today's tests cover is covered on the new page. The 4 Playwright files carry over
and drive the new page. The unit tests that read `tower.html` as source text (some extract its
inline functions by regex) cannot survive its retirement as written, so they are re-expressed as
component or page tests asserting the same behaviour. The behaviours, which are the real parity
contract:
- Restart never calls the stop API (#430);
- every URL the page requests or links is relative, and resolves under a proxy prefix (#234);
- the shell-tunnel poll behaviour (#1599);
- Open IDE's availability rules locally and through the cloud (#1914);
- workspace paths and IDE folder URIs render correctly for Windows paths (#1658, two files);
- the peers panel is shown or hidden by the same rules (peer-panel-template);
- API URLs resolve relative to the page (`api-url-resolution`).

**R7. Works through Codev Cloud's proxy** at `/t/<tower>/` as today's page does, within the
constraints in Constraints.

**R8. Useful with no cloud.** Nothing here needs a cloud connection.

### The management surface

Most of it exists; the role prompt names it. New:

- **Site status** (the machine panel's source) in one call: `GET /api/site` and
  `afx site [--json]`. Named for the site so it is not confused with `afx manager`, the agent.
  Reports:
  - load averages (1, 5, 15 min) and CPU count;
  - memory: total, free as the OS reports it (labelled as such), fleet RSS, and RSS by workspace
    where it can be had;
  - disk: free and total for each volume that holds a known workspace, and the volume holding
    `~/.agent-farm`, each listed once with the workspaces on it. Volumes are told apart by the
    device id of a path on them (`stat().dev`), since `statfs` gives no volume identity;
  - each workspace: running or not, and its agents (architects, builders, shells);
  - the Site Manager's own state.
  It reports numbers, not verdicts: judging "short of disk" is the Site Manager's job, guided by
  its role prompt. The route sits behind Tower's local key like every non-public route; what it
  reveals (workspace paths, volume sizes) is what `/api/status` and `/health` already reveal to the
  same caller, locally or through the owner's cloud proxy.
- **Set up a workspace from a repository** in one command: `afx workspace setup <repo> [<dir>]` —
  clone, then launch (which adopts a repository without `codev/`). `<repo>` is anything
  `git clone` accepts. The destination is `<dir>` if given, else `<siteManager.workspacesDir>/<repo
  name>` from machine config; with neither, it refuses and says how to set one. The derived
  `<repo name>` is the last component of the repository's path with any `.git` removed; it must
  be a single safe path component (no separator, not `.` or `..`), and the destination must
  resolve inside `workspacesDir`, or the command refuses and asks for `<dir>`. The destination
  must not exist at all — an existing directory, even an empty one, is refused — so the command
  only ever removes what it created itself. The new workspace appears on Home. Failures are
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
    (present for `not-ready`, `failed` and `off`, the text a person reads); `readinessKnown`
    (false for a harness with no screen profile); `address` (`manager`); `since` (when the state
    began).
  - *Site status* (`/api/site`, `afx site --json`): `load` (1, 5, 15 min) and `cpus`; `memory`
    (`total`, `free`, `fleetRss`, and `byWorkspace` where available); `volumes` (each with `free`,
    `total` and the workspaces on it); `workspaces` (each with `path`, `name`, `running`, and its
    live agents — the agents Tower holds terminals for now, not persisted rows); `siteManager` (the
    state above). A metric that cannot be read is `null` with a `reason` beside it, never zero and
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
2. **The landing page** — R5–R7: the two panes (the agent left, the displays right), Home,
   workspace tabs with the dashboard's embedded single-pane mode, mobile, the off and failed
   states, with today's landing-page tests carried over.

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
      `afx site`, including disk.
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
      Manager's terminal on the left and Home on the right — on claude and codex, and on opencode
      where installed.
- [ ] On every tab there are exactly two panes: the Site Manager's terminal on the left, the
      display on the right. An open workspace shows its dashboard in the embedded single-pane
      layout — its architect first and selected, its held-mail indicator present — and no second
      left pane. `/workspace/<b64>/` opened by itself is unchanged.
- [ ] Every action and link of today's landing page still works, locally and through the cloud
      proxy at `/t/<tower>/`; every behaviour in R6's list is covered by a passing test on the
      new page, and the 4 Playwright files pass against it.
- [ ] With eight workspace tabs open, Home's event stream, its status poll and the Site
      Manager's terminal all keep working.
- [ ] The page can be used by keyboard alone, and Site Manager state changes are announced.
- [ ] A workspace set up by the Site Manager appears on Home without a reload; "Open" shows its
      dashboard in place.
- [ ] With the Site Manager configured off, or failing to start, the landing page is fully usable
      and the left pane says why.
- [ ] Stale or malformed remembered tabs never break the page.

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

## Assumptions

- Same-origin iframes of `/workspace/<b64>/` work locally and through the proxy (the cloud sends
  `X-Frame-Options: SAMEORIGIN` and `frame-src` falls back to `default-src 'self'`). To be
  confirmed on cloud staging.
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

The issue's five open points are the design's real choices. Each is answered with the options
considered and a recommendation. Open point numbering follows the issue.

### Open point 1 — Scope in the data model

**Option A: nullable `workspace_path` plus a new `type` (recommended).** `terminal_sessions` gains
type `site-manager` and a nullable `workspace_path` by table-rebuild migration; NULL means machine
scope. `mailbox.workspace_path` becomes nullable the same way, so mail to the Site Manager is
addressed in machine scope. Its identity and resumable conversation id live in a one-row table of
its own (the architect table's counterpart), not in `architect`.

- Pros: the consumers that must see it — the startup reconcile and the husk sweep's registered set
  (the session holder needs its own machine-scope identity either way; see R1) — read the whole table and include it with no new code path. The consumers that must not see it
  query `WHERE workspace_path = ?`, which never matches NULL. Only the few whole-table readers
  that treat the column as a workspace (`getAllKnownWorkspacePaths`, whoami's running list, the
  builder lookup, Windows path canonicalization) need an explicit filter, and they are few enough
  to enumerate and test one by one. The audit names both `getAllKnownWorkspacePaths` and the
  filtered `getKnownWorkspacePaths`.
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

**Option A: a second entry in `apps/web`, served at `/`; retire `tower.html` (recommended).** The
landing page becomes React, reusing `Terminal` and `SplitPane`, built in the same Vite build with
`base: './'` and served by Tower at `/` with the key injected as the dashboard is. Workspace
dashboards are embedded as same-origin iframes of `./workspace/<b64>/` (making `App` hostable is a
later step). Home is a port of today's page, held to the parity inventory, and every test that
reads or drives `tower.html` is re-targeted at the new page with the same assertions.

- Pros: one UI stack; the terminal, split pane and mobile layout already exist and are tested;
  Home becomes components that can be unit-tested rather than a template evaluated with a stubbed
  `document`.
- Cons: the port is the largest single piece of work; subtle behaviours (#430 Restart, #234
  relative URLs, #1599 tunnel poll, #1914 IDE availability, #1658 Windows paths, peer panel, cloud
  connect validation) must each be carried over deliberately.
- Risk: medium; controlled by the parity inventory and the carried-over tests.

**Option B: patch `tower.html` in place** to add a terminal pane and tabs. Rejected, as the issue
recommends: xterm, the socket protocol, resize, reconnect and mobile handling would be
reimplemented in a 2,300-line inline script, duplicating `Terminal`.

**Option C: a new `apps/web` shell with today's `tower.html` embedded as the Home tab** (served at
a new path, in an iframe). Smallest change to Home and no port. Rejected: two UI stacks
indefinitely; Home's "Open" must reach across frames to open a tab in the shell; the machine panel
has to be written in the old stack; Home inside an iframe beside dashboards inside iframes.

### Open point 3 — An embedded dashboard without a double architect pane

Decided by the owner at the first spec review: always two panes, the agent on the left and the
display on the right, never three columns. An embedded dashboard therefore must not bring its own
left pane. (The first draft's recommendation, collapsing the Site Manager while a workspace tab is
open, is withdrawn; so is showing three columns.)

- **Option A: an embedded flag that selects the dashboard's existing single-pane layout at any
  width (recommended; the architect's proposal, checked against the code).** The single-pane
  layout already puts every tab, architects included, in one tab bar. Two facts make the flag
  necessary and sufficient: the layout is chosen by a width media query, which inside an iframe
  measures the iframe; and the full dashboard at `/workspace/<b64>/` must stay as it is. What the
  single-pane layout needs to serve a wide screen, all within that layout: architects first and
  the architect selected on open (today Work is first and selected); the desktop header's
  held-mail indicator and version (today absent from it); the remove-architect confirmation for a
  sibling architect's tab (today a generic close). `Terminal`'s mobile-only behaviour stays keyed
  to the window, not the flag. Cost: a small, contained change to the dashboard behind a flag;
  nothing changes without it.
- Option B: make the dashboard's `App` hostable inside the landing page without an iframe, with a
  prop that drops its left pane. The cleaner end state, but `App` assumes its own URL prefix
  (`getApiBase`, `location.pathname`, `document.title`); the issue already places that as a later
  step.
- Option C: a new, third dashboard layout for embedding. Rejected: the owner's direction and the
  architect's both say not to invent one, and the single-pane layout serves once the gaps above are
  closed.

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
- **Tower's records**, purged only after the tree is gone: the workspace's registry entry (it
  leaves Recent), its architect and builder records, its terminal-session rows (none remain after
  a stop), file tabs, cron task state and peer grants. Held mail addressed to its agents is
  dismissed (kept as history, never delivered); delivered mail history is kept. Nothing is left
  that could later resolve to an agent of the removed workspace.
- **Refused always, no flag overrides:**
  - a target that is not a workspace Tower knows (builder worktrees are not targets; `afx cleanup`
    owns those);
  - a workspace that is running — any live terminal Tower holds for it, any terminal-session row
    for it, or any process Tower knows it started for it. Removal never assumes a stop left nothing
    behind: if anything remains after `afx workspace stop`, it is refused as running and the
    report lists what remains;
  - a target that is itself a symbolic link;
  - after resolving the real path: the home directory, a filesystem root, the Site Manager's
    home, `~/.agent-farm` or anything inside it;
  - a target that contains another known workspace (other than its own builder worktrees), or
    lies inside one.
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

- None beyond the five open points above, which are the owner's to decide at spec-approval.

### Important (shapes design)

- Command and route names: `afx manager start|stop|restart|status|attach` (the agent),
  `afx site [--json]` and `GET /api/site` (the machine's status; named apart from the agent after
  review), `afx workspace setup`, `afx workspace remove`, the dashboard's `?embedded=1`, and the
  config keys `siteManager.enabled`, `siteManager.workspacesDir`, `shell.siteManager`,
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
4a. Not ready: a stub harness that shows a trust-style prompt and never reaches its
    ready prompt is reported *not ready* after the grace period by `afx status`,
    `afx manager status` and `/api/status`, with one notification broadcast; when the stub then
    shows its ready prompt, the state becomes running. The classification is also checked against
    recorded real screens of the claude and codex folder-trust and sign-in prompts, and a stub that
    boots slowly but within the grace period raises no notification.
5. Harness missing or retired: Tower starts and serves; `afx manager status`, `/api/status` and the
   left pane give the reason.
6. It never appears in `getAllKnownWorkspacePaths`, `/api/workspaces`, `/api/status`'s
   workspaces, whoami's running workspaces, `afx workspace list`'s workspace rows, or the landing
   page's workspace lists.
7. Migration: a v21 database with architect, builder and shell sessions and held mail migrates;
   every row survives; the migrated schema equals a fresh install's; the CHECK accepts the new type
   and still rejects unknown types.
8. Windows: home directory, spawn and reconnect work on the Windows workflow.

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
17. `afx workspace setup <local bare repo>`: cloned into the given dir, launched, adopted when it
    has no `codev/`; refuses an existing non-empty destination; refuses with no `<dir>` and no
    `siteManager.workspacesDir`; refuses an existing empty destination; refuses a repository whose
    derived name is not a safe single component or resolves outside `workspacesDir`; a failing
    clone leaves no directory and no registry entry; a
    clone whose launch fails stays, exit non-zero, with the path and error.
18. `afx workspace remove`: dry run by default; refuses a running workspace (including one whose
    stop left a terminal row or process behind, listed in the report), an unknown path, a
    symlinked target, home, root, the Site Manager's home, `~/.agent-farm`, a directory containing
    or inside another workspace; refuses uncommitted / untracked / stashed / unpushed work (no
    remote; branch ahead of its remote-tracking ref; detached HEAD) in the workspace, a builder
    worktree or a submodule unless `--force`; refuses a non-git directory unless `--force`; with
    `--yes` re-checks, deletes the tree, then purges its records and dismisses its held mail; a
    deletion failing part-way exits non-zero and keeps the records.

### Landing page (Playwright, against a test Tower)

19. Two panes; divider drags and is remembered across reload; Home is first and not closable.
20. Every parity-inventory action works on Home (the carried-over e2e tests plus one per action
    not already covered).
21. "Open" on a workspace opens an in-place tab with the dashboard in embedded mode; at desktop
    width the page shows exactly two panes (Site Manager left, the workspace's single-pane
    dashboard right), the architect tab first and selected, the held-mail indicator present; a
    sibling architect's close asks for confirmation; the new-browser-tab option opens
    `/workspace/<b64>/` in its usual split layout; the Site Manager pane is on every tab.
21a. Dashboard embedded flag, unit level: architects first and selected on open; `?tab=` still
    wins; header indicator rendered; virtual keyboard not shown at desktop width; without the flag
    the layout is selected by width exactly as today.
21b. Many tabs: with eight workspace tabs open, only the active one holds a dashboard; Home's
    event stream, status poll and the Site Manager's terminal socket still work; switching tabs
    loads the dashboard and its terminals replay.
21c. Keyboard and assistive technology: tab list arrow-key navigation and close; divider moved by
    arrow keys; narrow-screen pane switch; focus moves into the selected tab's content; Site
    Manager state change announced (Playwright, with an accessibility-tree check).
22. Open tabs and the active tab survive reload; malformed storage is ignored; a remembered tab
    for a removed workspace is dropped; a tab for a stopped workspace shows Start and Close.
23. Narrow viewport: one pane at a time with a switch.
24. Site Manager off / failed: the left pane shows the reason and Start; the right pane works.
25. `?tab=`, `?fullscreen=1`, `/ide/`, the annotator and `/index.html` still work.
26. Served under a `/t/<tower>/` prefix (a local proxy stand-in): every request the page makes is
    relative and succeeds; no request under `/__tower/`; no `eval`/`new Function` in the bundle; no
    `data:` fonts; terminal WebSocket same-origin.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A whole-table reader treats a NULL `workspace_path` as a workspace and crashes or lists it | Medium | High | Enumerate every `terminal_sessions`/`mailbox` reader; filter explicitly; a test per reader with a Site Manager row present |
| Mail to the Site Manager is accepted but never drained, because a mailbox query uses `workspace_path = ?` | Medium | High | Requirement that every mailbox path matches machine scope explicitly; a test per path (test 12) |
| Several open workspace tabs exhaust the browser's per-origin connections and stall the page | High if tabs stay live | High | Only the active workspace tab is live (R5); test 21b |
| Table-rebuild migrations lose or reshape rows on existing installs | Low | High | Migration tests from a populated v21 database; fresh-vs-migrated schema equality test |
| Landing-page port drops a behaviour of today's page | Medium | High | Parity inventory in this spec; every existing test carried over with the same assertions; Playwright per action |
| Through the cloud proxy, the new page breaks a CSP rule or an absolute URL slips in | Medium | Medium | Prefix-served Playwright test; bundle scan for `eval`/`new Function`/`data:` fonts; staging check by the architect |
| The Site Manager starts in every test Tower (spawning a real harness) | Medium | Medium | Requirement (R1): test-helper Towers never start a real-harness Site Manager whatever the user config says; tests turn it on with a stub harness |
| A resuming Site Manager loops on a colliding `--resume` or is misread as foreign by the session holder (#1224) | Medium | Medium | Machine-scope identity for the session holder (R1); test 15b |
| `completeAddress`/`tryFormatAddress` mishandle a workspace-less address | Medium | High | The grammar revision covers parse, complete, format and compare (R3); test 10 |
| Harness folder-trust prompt on first launch in the non-repo home | High | Low | *Not ready* state, status remedy and one notification in PR 1; visible in the left pane in PR 2; answered once |
| An agent misuses removal and deletes work | Low | High | Dry run by default, hard refusals no flag overrides, `--force` only for unsaved work, re-check at deletion time, role prompt asks first |
| Work pushed nowhere is judged "pushed" from a stale remote-tracking ref | Low | Medium | Stated in the report (local refs, not fetched); the person is asked before `--yes` |
| Identity spoofing: any process can set the Site Manager env var | Low | Medium | Same trust model as architects today; inherits #1214 |
| Older Tower on a migrated database | Low | Low | It drops the Site Manager's row (reads as a missing workspace); documented |
| An embedded dashboard brings a second left pane, or embedding loses a dashboard feature | Medium | Medium | Owner's two-pane rule (R5); embedded flag selects the single-pane layout and closes its three gaps (architect first/selected, held-mail header, architect-close confirmation); tests 21, 21a |
| A folder-trust or sign-in prompt is misread as a ready prompt, or the reverse | Medium | Medium | Same screen classification as the render gate, checked against recorded real prompt screens (test 4a); a harness with no profile reports "readiness not known" rather than guessing |
| Mail to an opencode Site Manager holds `no-profile` | Medium (on opencode) | Medium | Existing limitation shared with opencode architects; out of scope; documented |

## Out of Scope

- Anything on the cloud side, and anything that spans more than one machine.
- Delivering to `manager` across Towers, and the Site Manager sending across Towers (the peer
  contract is not revised in this project).
- Enforcing limits between workspaces; a scheduler across workspaces.
- Renaming workspace, architect or builder.
- Making the dashboard's `App` hostable without an iframe.
- New Home actions for setup or removal (the Site Manager does those).

## References

- Issue #2041 (this brief).
- Spec 1940 (address grammar), Spec 1967 (Tower-to-Tower messaging), Spec 1313 (mailbox-first
  delivery), Spec 1595 (agent attention states), Spec 1134 (whoami), Spec 755/786 (multiple
  architects), Spec 1658 (Windows native).
- Issues #1214 (architect identity hardening), #1227 (husk sweep), #1338 (retired harnesses),
  #1566 and #1963 (VS Code Tower and Cockpit views), #430, #234, #1599, #1914.
- `codev/resources/arch.md` — Agent Farm Internals, Invariants & Constraints.
