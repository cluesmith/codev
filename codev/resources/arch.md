# Codev Architecture Documentation

## Overview

Codev is a Human-Agent Software Development Operating System. This repository serves a dual purpose: it is both the canonical source of the Codev framework AND a self-hosted instance where Codev uses its own methodology to develop itself.

## Quick Start for Developers

**To understand Codev quickly:**
1. Read `codev/resources/cheatsheet.md` - Core philosophies, concepts, and tool reference
2. Read `CLAUDE.md` (or `AGENTS.md`) - Development workflow and Git safety rules
3. Check GitHub Issues - Current project status and what's being worked on

**To understand a specific subsystem:**
- **Agent Farm**: Start with the Architecture Overview diagram in this document, then `packages/codev/src/agent-farm/`
- **Client SDK**: `packages/sdk/` — TowerClient, workspace encoding, EscapeBuffer, ReconnectPolicy, SSE (environment-agnostic; every client's path to Tower)
- **Server Runtime**: `packages/core/` — local-key issuance, homedir-derived paths (server-side only)
- **VS Code Extension**: `apps/vscode/` — thin client over Tower API
- **Dashboard**: `apps/web/` — React SPA served by Tower
- **Consult Tool**: See `packages/codev/src/commands/consult/` and `codev/roles/consultant.md`
- **Protocols**: Read the relevant protocol in `codev/protocols/{spir,maintain,experiment}/protocol.md`

**To add a new feature to Codev:**
1. Create a GitHub Issue describing the feature
2. Create spec using template from `codev/protocols/spir/templates/spec.md`
3. Follow SPIR protocol: Specify → Plan → Implement → Review

## Quick Tracing Guide

For debugging common issues, start here:

| Issue | Entry Point | What to Check |
|-------|-------------|---------------|
| **"Tower won't start"** | `packages/codev/src/agent-farm/servers/tower-server.ts` | Port 4100 conflict, node-pty availability |
| **"Workspace won't activate"** | `tower-instances.ts` → `launchInstance()` | Workspace state in global.db, architect command parsing |
| **"Terminal not showing output"** | `tower-websocket.ts` → `handleTerminalWebSocket()` | PTY session exists, WebSocket connected, shellper alive |
| **"Terminal not persistent"** | `tower-instances.ts` → `launchInstance()` | Check shellper spawn succeeded, dashboard shows `persistent` flag |
| **"Workspace shows inactive"** | `tower-instances.ts` → `getInstances()` | Check `workspaceTerminals` Map has entry |
| **"Builder spawn fails"** | `packages/codev/src/agent-farm/commands/spawn.ts` → `upsertBuilder()` | Worktree creation, shellper session, role injection |
| **"Gate not notifying architect"** | `commands/porch/notify.ts` → `notifyArchitect()` | porch sends `afx send architect` directly at gate transitions (Spec 0108) |
| **"Consult hangs/fails"** | `packages/codev/src/commands/consult/index.ts` | CLI availability (gemini/codex/claude), role file loading |
| **"State inconsistency"** | `packages/codev/src/agent-farm/state.ts` | SQLite in the user-global `~/.agent-farm/global.db` (Issue #1118); rows scoped by `workspace_path` |
| **"Port conflicts"** | `packages/codev/src/agent-farm/db/schema.ts` | Global registry at `~/.agent-farm/global.db` |
| **"Init/adopt not working"** | `packages/codev/src/commands/{init,adopt}.ts` | Skeleton copy, template processing |

**Common debugging commands:**
```bash
# Check terminal sessions and workspaces
sqlite3 -header -column ~/.agent-farm/global.db "SELECT * FROM terminal_sessions"

# Check if Tower is running
curl -s http://localhost:4100/health | jq

# List all workspaces and their status
curl -s http://localhost:4100/api/workspaces | jq

# Check terminal sessions on Tower
curl -s http://localhost:4100/api/terminals | jq

# Check shellper processes (Spec 0104)
ls ~/.codev/run/shellper-*.sock 2>/dev/null

# Check Tower logs (if started with --log-file)
tail -f ~/.agent-farm/tower.log
```

## Glossary

| Term | Definition |
|------|------------|
| **Spec** | Feature specification document (`codev/specs/XXXX-*.md`) defining WHAT to build |
| **Plan** | Implementation plan (`codev/plans/XXXX-*.md`) defining HOW to build |
| **Review** | Post-implementation lessons learned (`codev/reviews/XXXX-*.md`) |
| **Builder** | An AI agent working in an isolated git worktree on a single spec |
| **Architect** | The human + primary AI orchestrating builders and reviewing work |
| **Consultant** | An external AI model (Gemini, Codex, Claude) providing review/feedback |
| **CMAP** | "Consult Multiple Agents in Parallel" — shorthand for running 3-way parallel consultation (Gemini + Codex + Claude) |
| **Agent Farm** | Infrastructure for parallel AI-assisted development (dashboard, terminals, worktrees) |
| **Protocol** | Defined workflow for a type of work (SPIR, ASPIR, AIR, BUGFIX, MAINTAIN, EXPERIMENT, RELEASE) |
| **SPIR** | Multi-phase protocol: Specify → Plan → Implement → Review |
| **BUGFIX** | Lightweight protocol for isolated bug fixes (< 300 LOC) |
| **MAINTAIN** | Codebase hygiene and documentation synchronization protocol |
| **Workspace** | Tower's term for a registered project directory. Used in API paths and code; synonymous with "project" in user-facing contexts |
| **Worktree** | Git worktree providing isolated environment for a builder |
| **node-pty** | Native PTY session manager, multiplexed over WebSocket |
| **Shellper** | Detached Node.js process owning a PTY for session persistence across Tower restarts (Spec 0104) |
| **SessionManager** | Tower-side orchestrator for shellper process lifecycle (spawn, reconnect, kill, auto-restart) |
| **Skeleton** | Template files (`codev-skeleton/`) copied to projects on init/adopt |
| **Peer** | Another of the owner's Towers on the same Codev Cloud account, messaged through the cloud's relay (`afx://<tower>/…`, Spec 1967) |
| **Grant** | A receiving Tower's permission for one peer to message named recipients there, delivered or held for release; default deny (Spec 1967) |

## Invariants & Constraints

**These MUST remain true - violating them will break the system:**

1. **State Consistency**: the user-global `~/.agent-farm/global.db` is the single source of truth for architect/builder/util state (Issue #1118 retired the per-workspace `.agent-farm/state.db`; rows are disambiguated by `workspace_path`). Never modify it manually.

2. **Single Tower Port**: All projects are served through Tower on port 4100. Per-project port blocks were removed in Spec 0098. Terminal sessions and workspace metadata are tracked in `~/.agent-farm/global.db`.

3. **Worktree Integrity**: Worktrees in `.builders/` are managed by Agent Farm. Never delete them manually (use `afx cleanup`). A builder worktree is **never a workspace** (#1809): Tower's `launchInstance` refuses any path with a `.builders/<id>` segment (no known-workspace row, no architect), and a VS Code window rooted at a worktree attaches read-only to the parent root (no activate, no Tower auto-start, no Agents view, no parent-scoped toasts/counts/badge, contextual panel pinned to its own builder). Classify such paths only through `@cluesmith/codev-sdk/builder-worktree` so Tower and the extension cannot drift.

4. **CLAUDE.md ≡ AGENTS.md**: These files MUST be identical. They are the same content for different tool ecosystems.

5. **Skeleton Independence**: The skeleton (`codev-skeleton/`) is a template for OTHER projects. The `codev/` directory is OUR instance. Don't confuse them.

6. **Git Safety**: Never use `git add -A`, `git add .`, or `git add --all`. Always add files explicitly.

7. **Human Approval Gates**: Only humans can transition `conceived → specified` and `committed → integrated`.

8. **Consultation Requirements**: External AI consultation (Gemini, Codex) is mandatory at SPIR checkpoints unless explicitly disabled.

9. **Tower API Authentication**: Tower's local HTTP + WebSocket API enforces request authentication (advisory GHSA-xvjp-7748-v88v). Every route outside the narrow public-route allowlist (`isPublicRoute` in `agent-farm/utils/server-utils.ts`) requires the shared local key (`~/.agent-farm/local-key`), sent as the `codev-tower-key` HTTP header or a `Sec-WebSocket-Protocol` subprotocol, and fails closed with 401 (the server also accepts the legacy `codev-web-key` header for one release). Any new Tower route must decide public-vs-keyed — a wrong allowlist entry either breaks a pre-auth path (health/version probes, the served HTML shells + static assets, the cloud OAuth callback redirect) or exposes a data route. The key is delivered to browser shells via same-origin serve-time injection; those shell responses omit `Access-Control-Allow-Origin` so the injected key is not cross-origin readable. **One ambient exception (Issue #1869):** the `/ide` prefix also accepts the `codev-ide-session` cookie (`HMAC(localKey, purpose)`, HttpOnly, SameSite=Strict, Path=/ide), minted by the key-gated `POST /api/ide/session`. It is decided only in `decideForwardAuthorization` (Host, then key header, then cookie), and the cookie branch refuses requests whose `Origin` / `Sec-Fetch-Site` show another origin, because ports are not part of a cookie site and WebSockets bypass CORS. Tower must never set `Access-Control-Allow-Credentials`: `isAllowedOrigin` reflects any `localhost:<port>`, so that header would let other local pages read cookie-authorized responses. For a LOCAL request the forward also stamps `x-forwarded-host` = the incoming Host (the IDE server builds the workbench's `remoteAuthority` from it, so without it the workbench dials the IDE port directly and bypasses this seam), strips the IDE server's `vscode-tkn` Set-Cookie and injects the token into the workbench's `vscode-workbench-web-configuration` instead (a cookie is readable by every localhost port), and always replaces any browser-held `vscode-tkn` with the token file's value; the token is regenerated on every IDE server spawn, never on adopt. Client-supplied `x-forwarded-*` never reach the IDE server. For a TUNNEL-borne request the server's `vscode-tkn` Set-Cookie is relayed scoped to `Path=/t/<tower-name>/ide` (Issue #1914), so towers sharing the cloud origin cannot overwrite each other's cookie; with no usable public authority it is stripped. Path keeps cookies apart, it is not an isolation boundary. **One tunnel admission (Issue #2403):** on the two terminal routes only (`/ws/terminal/:id`, `/workspace/<enc>/ws/terminal/:id`), a socket without the right key in its subprotocol is also admitted when the tunnel's marker is present, the `codev-tower-key` `TunnelClient` stamps matches, and its `Origin` is present and is the origin of the Codev Cloud server the *connected* tunnel client was made for (`TunnelClient.connectedServerUrl()`, never the config file); origins are compared parsed. It lets a Codev Cloud page that must not hold the key open a stuck agent's terminal, and the `Origin` check does the second job the subprotocol key did (no other website opens a socket with the person's signed-in browser). It is decided only in `decideWebSocketAuthorization`, with a fixed reason per refusal; every other socket keeps the subprotocol rule, and the IDE forward's seam does not depend on it. A page's terminal socket offers only the key Tower served it with (`servedWebKey()`), never one from storage.

10. **Terminal dimensions must be earned, not assumed**: `PtySession` tracks *requested* dims separately from *applied* dims, and commits `cols`/`rows` — and re-wraps the render gate's classification mirror — only after the resize is confirmed to have reached the process. A resize that the shellper drops leaves Tower's dims where they were and sets an *outstanding* flag; the REST resize routes answer **409 `RESIZE_DROPPED`** (404 stays reserved for an unknown session id) rather than 200-echoing the requested dims. On attach, the shellper's WELCOME geometry wins over Tower's belief. This is load-bearing for `afx send`: the render gate classifies a headless mirror of the screen, and its verdict is only meaningful if that mirror wraps text the way the real TUI does — on a committed 139x63 fixture, classifying at 135 or 131 columns yields `busy:no-region-end`, a hold that never clears. Never assign dims before confirming the resize landed, and never discard the boolean that says it did not.

11. **Every write into a `PtySession` counts as human input unless it explicitly opts out** (Issue #1473): `write(data, origin)` defaults `origin` to `'external'`, and that default is the invariant, not a convenience. The delivery gate's input signal is recorded inside `write()` rather than at each call site precisely so a new writer is counted *by default* and a forgotten call site fails safe (an extra hold) instead of silently reopening the race. `'delivery'` is the only opt-out and is correct for exactly one thing: bytes the gate itself just authorised. Anything else that reaches a PTY — the REST write route, the terminal WebSocket, `--interrupt`'s `^C`, an escape write, a future client — is foreign input and must keep the default. Reviewing a new `write()` call means asking "did the gate authorise these bytes?"; if the answer is anything but yes, passing `'delivery'` is a defect, and one that no gate test will catch because gate tests supply their own sessions.

12. **A NULL `workspace_path` is machine scope** (Spec 2041): it belongs to the machine, never a workspace. In `terminal_sessions` it is the Machine Manager's terminal (the one agent tied to no workspace, always in machine scope) or a shell on the machine (type `shell`, Spec 2225), and nothing else (`CHECK ((workspace_path IS NULL AND type IN ('machine-manager', 'shell')) OR (workspace_path IS NOT NULL AND type <> 'machine-manager'))`, migration v31); a reader that wants one of the two asks for its type. A `mailbox` row with it is a message to the Machine Manager. Every reader of a workspace-keyed table must filter or branch on it: a machine-scope row is never listed as a workspace, reconciled against a directory, or swept as a husk. In SQL, `workspace_path = ?` never matches NULL, so the inbox matches scope only through its one predicate (`SCOPE_MATCH`, `workspace_path IS ?`, in `db/mailbox.ts`), held to it by a structural test. The Machine Manager's live terminal handle lives in `servers/machine-manager.ts`, never in `workspaceTerminals`, whose keys are listed as workspaces.

## Agent Farm Internals

This section provides comprehensive documentation of how the Agent Farm (`afx`) system works internally. Agent Farm is the most complex component of Codev, enabling parallel AI-assisted development through the architect-builder pattern.

Inter-agent messaging (`afx send`: the inbox, the render gate that decides when a message may be written to a prompt, and the write locks) is documented under Core Components, [7. Message Delivery](#7-message-delivery-afx-send--inbox-first-spec-1313).

### Architecture Overview

Agent Farm orchestrates multiple AI agents working in parallel on a codebase. Two clients connect to the same Tower server:

```
┌─────────────────────────────┐  ┌─────────────────────────────┐
│  Browser Dashboard          │  │  VS Code Extension          │
│  (React SPA on Tower :4100) │  │  (apps/vscode)              │
│                             │  │                             │
│  xterm.js terminals         │  │  Pseudoterminal ↔ WS        │
│  Work View (React)          │  │  Sidebar TreeViews          │
│  SSE for updates            │  │  SSE for updates            │
└──────────────┬──────────────┘  └──────────────┬──────────────┘
               │ HTTP + WebSocket + SSE          │
               └────────────────┬────────────────┘
                                ▼
┌───────────────────────────────────────────────────────────────────┐
│                    Tower Server (:4100)                            │
│              HTTP routes + WebSocket + SSE push                   │
│                                                                   │
│                  ┌───────────────────┐                             │
│                  │ Terminal Manager  │                             │
│                  │  (node-pty PTY    │                             │
│                  │   sessions)       │                             │
│                  └────────┬──────────┘                             │
└───────────────────────────┼───────────────────────────────────────┘
                            │ WebSocket /ws/terminal/<id>
              ┌─────────────┼─────────────┬─────────────┐
              ▼             ▼             ▼             ▼
   ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐
   │ Shellper │  │ Shellper │  │ Shellper │  │ Shellper │
   │ (unix    │  │ (unix    │  │ (unix    │  │ (unix    │
   │  socket) │  │  socket) │  │  socket) │  │  socket) │
   │ architect│  │ builder  │  │ builder  │  │  shell   │
   └────┬─────┘  └────┬─────┘  └────┬─────┘  └──────────┘
        │             │             │
        ▼             ▼             ▼
   ┌──────────┐  ┌──────────┐  ┌──────────┐
   │  Main    │  │ Worktree │  │ Worktree │
   │  Repo    │  │ .builders│  │ .builders│
   │          │  │  /0003/  │  │  /0005/  │
   └──────────┘  └──────────┘  └──────────┘
```

**Key Components**:
1. **Tower Server**: Single daemon HTTP server (port 4100) serving React SPA and REST API for all projects
2. **Terminal Manager**: node-pty based PTY session manager with WebSocket multiplexing (Spec 0085)
3. **Shellper Processes**: Detached Node.js processes owning PTYs for session persistence (Spec 0104)
4. **SessionManager**: Tower-side orchestrator for shellper lifecycle (spawn, reconnect, kill, auto-restart)
5. **Git Worktrees**: Isolated working directories for each Builder
6. **SQLite Databases**: State persistence (local and global)

**Data Flow** (both clients use the same Tower API):
1. User opens browser dashboard at `http://localhost:4100` or VS Code auto-connects on workspace open
2. Client subscribes to SSE at `/api/events` for real-time push notifications
3. Client fetches workspace state via `/api/overview` and `/workspace/:encoded/api/state`
4. Terminals connect via WebSocket to `/workspace/:encoded/ws/terminal/<id>` (binary protocol: `0x00` control, `0x01` data)
5. Terminal creation uses `SessionManager.createSession()` for persistent shellper-backed sessions
6. Shellper-backed PtySessions delegate write/resize/kill to the shellper's Unix socket via `IShellperClient`
6. Builders work in isolated git worktrees under `.builders/`

### Port System

As of Spec 0098, the per-project port allocation system has been removed. Tower on port 4100 is the single HTTP server for all projects. All terminal connections are multiplexed over WebSocket using URL path namespaces `/workspace/<base64url>/ws/terminal/<id>`.

**Which Tower an afx command reaches** (Spec 2041): `--port`, then `CODEV_TOWER_PORT`, then 4100, resolved when the command runs (never at import) by `agent-farm/lib/tower-port.ts`, which the CLI's `TowerClient` and every Tower-contacting command use. Tower sets `CODEV_TOWER_PORT` in every session it creates (architects, builders, shells, the Machine Manager, cron task commands), so an agent talks to the Tower that launched it. A set value that is not a port is an error naming the variable; when no Tower answers on the chosen port the command fails with the port and its source, and never tries 4100 instead. The sdk's `TowerClient` stays environment-agnostic (`options.port ?? 4100`); the VS Code extension keeps its own `towerPort` setting.

#### Global Registry (`~/.agent-farm/global.db`)

The global registry is a SQLite database that tracks workspace metadata and terminal sessions across all projects. See `packages/codev/src/agent-farm/db/schema.ts` for the full schema.

> **Historical note** (Specs 0008, 0098): The global registry originally tracked per-project port block allocations (100 ports per project, starting at 4200). After the Tower Single Daemon architecture (Spec 0090) made per-project ports unnecessary, `port-registry.ts` was deleted and the registry repurposed for terminal session and workspace tracking.

### Shellper Process Architecture (Spec 0104, renamed from Shepherd in Spec 0106)

Shellper processes provide terminal session persistence. Each terminal session is owned by a dedicated detached Node.js process (the "shellper") that holds the PTY master file descriptor. Tower communicates with shellpers over Unix sockets.

**Historical note**: Originally named "Shepherd" (Spec 0104), renamed to "Shellper" (Spec 0106). DB migration v8 renames `shepherd_*` columns to `shellper_*` and renames socket files from `shepherd-{id}.sock` to `shellper-{id}.sock`.

```
Browser (xterm.js, scrollback: 50000)
  |  WebSocket (binary hybrid protocol, unchanged)
Tower (SessionManager -> PtySession -> RingBuffer)
  |  Unix Socket (~/.codev/run/shellper-{sessionId}.sock)
Shellper (PTY owner + replay buffer: 10,000 lines OR 8MB, whichever first)
  |  PTY master fd
Shell / Claude / Builder process
```

#### Shellper Lifecycle

1. **Spawn**: Tower calls `SessionManager.createSession()`, which spawns `shellper-main.js` as a detached child (`child_process.spawn` with `detached: true`). Shellper writes PID + start time to stdout, then Tower calls `child.unref()`. The launch travels on two channels (`terminal/shellper-launch.ts`, #1697): what the shellper acts on (command, the whole argument list, cwd, the whole environment, size) is one JSON document on its standard input, read to the end before anything else, and a shellper without a valid one refuses to start; its one command-line argument holds only what identifies it to readers of the process table (`shellper-cmdline.ts`): the socket path (and on Windows `socketDir`, `sessionId`, `deferPty`), `cwd`, the identity variables `CODEV_ARCHITECT_NAME` / `CODEV_MACHINE_MANAGER` / `CODEV_SITE_MANAGER` under `env`, and the agent's session flag with its id under `args`, from one allowlist. Anything a reader needs from a shellper's command line goes on that allowlist; nothing else of the args or env may, since `ps` output travels and Windows caps a command line at 32,767 characters. A shellper started before #1697 carries the whole config there; readers find the same fields in both shapes.
2. **Connect**: Tower connects to the shellper's Unix socket at `~/.codev/run/shellper-{sessionId}.sock` via `ShellperClient`. Handshake: Tower sends HELLO, shellper responds with WELCOME (pid, cols, rows, startTime, plus optional `lastDataAt`, `alwaysSendsReplay`, and the spawned `command`/`args`). The identity fields are **authoritative** (PIR #1475): `PtySession.command` reads through to what the shellper says it actually spawned — refreshed across reconnects and SPAWN relaunches — and falls back to the persisted `terminal_sessions.command` (Spec 1313) only when the shellper reports none. Every field ADDED to WELCOME after v1 (`lastDataAt`, `alwaysSendsReplay`, `command`/`args`) is optional-by-design — the v1 core (`version`, `pid`, `cols`, `rows`, `startTime`) is still required — so `PROTOCOL_VERSION` never has to move: the client rejects any shellper OLDER than itself, so a bump would disconnect every live pre-upgrade shellper on the first restart after an upgrade.
3. **Data flow**: Shellper forwards PTY output as DATA frames to Tower. Tower pipes DATA frames to all attached WebSocket clients via PtySession.
4. **Tower restart**: Shellpers continue running as orphaned OS processes. On restart, Tower queries SQLite for sessions with `shellper_socket IS NOT NULL`, validates PID + start time, reconnects via Unix socket, and receives REPLAY frame with buffered output.
5. **Kill**: Tower sends SIGTERM via SIGNAL frame, waits 5s, SIGKILL if needed. Cleans up socket file.
6. **Graceful degradation**: If shellper spawn fails, Tower falls back to direct node-pty (non-persistent). SQLite row has `shellper_socket = NULL`. Dashboard shows "Session persistence unavailable" warning.

#### Connection-loss recovery (#1198)

A Tower↔shellper connection that dies **unexpectedly** (post-handshake socket error, protocol/parser error, or remote hangup without an EXIT frame) self-heals instead of zombifying or tearing down:

- **Close-emission contract** (`shellper-client.ts`): `cleanup(intentional)` records `_closePending` when it tears down a live connection that was not asked to die via `disconnect()`; the socket `'close'` event consumes it and emits `'close'` exactly once. The decision is captured at teardown time because error paths run `cleanup()` *before* the close event fires — reading `_connected` inside the close handler is the bug that swallowed the emission (silent zombie terminals). Intentional teardown (`disconnect()`, `killSession`, `detachShellper`, `shutdown()`) never emits `'close'`.
- **In-place reconnect** (`session-manager.ts`): on unexpected close, `recoverSession` retries the connection against the still-alive shellper (3 attempts at 500ms/1s/2s, preflighted by PID-alive + start-time + socket-file checks; capped at 3 consecutive rounds with a 30s stability reset), replacing `session.client` and emitting `'session-reconnected'` on success. Only exhaustion or an unreachable process takes the historical dead path (`removeDeadSession` + `'session-error'`).
- **Deferred teardown** (`pty-session.ts`): PtySession's close handler arms a grace timer (`SHELLPER_CLOSE_GRACE_MS`, 15s — sized above a full recovery round) instead of tearing down immediately; `attachShellper()` cancels it. The tower layer subscribes to `'session-reconnected'` and re-attaches the replacement client (empty replay — the ring buffer already holds history), and logs `'session-error'` at ERROR.
- **Write observability**: `ShellperClient.write()/resize()` and `PtySession.write()/resize()` return delivery booleans; `PtySession.writable` reports live-socket connectivity (a dying session still shows `status: running` until teardown). The send router returns 503 `TERMINAL_NOT_WRITABLE` and logs `Message DROPPED` instead of `Message sent`; the deferred-send buffer holds messages while a session is unwritable and drops loudly only at max age.

**Oversized frames are dropped, not fatal** (#1198 incident): a long-lived full-screen TUI session's replay buffer (newline-free, unbounded partial — see #1047) can exceed `MAX_FRAME_SIZE` (16MB). Old shellper binaries send it anyway, and treating it as a fatal parser error is what zombified the same terminals on every reconnect — and, once recovery retried a *deterministic* failure to exhaustion, escalated to killing live sessions. The `FrameParser` therefore discards an oversized frame incrementally (emitting `'frame-skipped'`) and keeps the stream alive; `ShellperClient` resolves replay waiters with an empty replay (viewers repaint via the post-connect resize nudge); new shellpers cap the replay they send to `REPLAY_PAYLOAD_MAX` (8MB tail). This must stay Tower-side-tolerant: running shellpers are old binaries that survive Tower upgrades.

**Live output reaches Tower whole, and a loss is said** (#2234). `ShellperProcess.broadcast()` queues every frame whatever `socket.write()` returns: `false` only means more than the stream's high-water mark (64 KiB on Node 22 and later) is queued, which a full-screen redraw is. Until #2234 it dropped frames from that moment until the socket drained (Bugfix #313's answer to cutting the connection), and an app that then sat idle left Tower's screen copy, ring and windows without the end of its frame, its input box among it, for good. Now only a connection with more than `MAX_QUEUED_OUTPUT_BYTES` (16 MiB, twice the largest replay) queued has output dropped; the shellper logs it and, once drained, sends Tower a `GAP` frame (0x0b, ignored by older Towers). A terminal connection (`afx attach`) is queued and capped the same way but gets no GAP: a person watching it can redraw it. `PtySession` then treats its copy as rebuilt: the gate's repaint nudge is re-armed and a window opened on it is owed a redraw. The gate asks an app at most twice per arming (the second ask `REPAINT_RETRY_AFTER_MS`, 10 s, after the first). A shellper keeps the code it started with, so only sessions started after the upgrade get the queue; WELCOME's `reportsGaps` says which. For a session whose shellper does not report gaps, and so may drop silently, a composer the gate had read and no longer finds while a message waits also arms the two asks (cause `composer-lost`, named in the ask's log line beside `adopted` and `gap`). Only the gate reading a composer again re-opens the way to two more, so an ask whose own answer is cut cannot arm the next. This is about Tower's own copy, which the render gate reads; a browser window is one layer further out, and `tower-websocket.ts` still drops output to a window whose WebSocket has more than 1 MiB buffered, with no signal (Refresh redraws it; #2236).

**An old session process is re-read, not asked** (#1897). A shellper started before #2234 still drops output as above, its answer to a redraw request included, so asking only cuts the copy again, and any large draw of the app's own cuts it too (the field case: an idle agy agent's copy, seeded whole from the replay at a Tower restart, cut by the app's own redraw seconds later). But it appends every byte to its replay before it broadcasts, and writes the replay whole on HELLO. So for a session whose process says on WELCOME that it does not report gaps (`PtySession.predatesOutputFix`), the gate never asks: `rereadFromSessionProcess` opens a second connection as a `'terminal'` client (`ShellperClient.readReplay`), which a shellper never takes for Tower's, so Tower's own connection stays and nothing but HELLO is sent (no input, no resize), takes the replay, listens on that connection for `REREAD_SETTLE_MS` (250 ms), and feeds the replay to the mirror after a full reset (RIS), as an adoption does. It runs only when the gate reads no composer, after `REREAD_QUIET_MS` (1.5 s) without output, and only if the app has drawn since the last re-read. A replay is not used when output came after it was taken: on the second connection (the process registers it before writing its replay, so every DATA frame there is later output, and the first reaches it even if it backs up) or on Tower's own. Quiet and "drawn since" are read on Tower's connection, which such a process drops output to, and still hold: the write that finds the socket full is itself sent, and the drop ends at 'drain', once Tower has read what was queued, so output Tower never got is older than the last byte it got. Each costs the replay (at most 8 MiB; an agy-sized one is about 1 MB, read and parsed in tens of ms) and the 250 ms listen. A test runs it against a frozen copy of the pre-fix shellper (`terminal/__tests__/fixtures/pre-2234-shellper/`). A copy rebuilt this way that still shows no input box is a real hold, worded on every surface with the sdk's `OLD_SESSION_PROCESS_WORDS`, and `afx machine` names the agents still on such a process. The gate's no-composer log lines carry the terminal log's length (`PtySession.diskLogLength`), so a replay of that log can stop at the moment the gate read.

**Replay is bounded at every layer, and every bound is a lossy tail-cut** (#1205). The shellper's replay buffer was originally capped by line count alone; a full-screen TUI redraws in place via cursor addressing and emits almost no newlines, so the line ceiling never fired and the buffer grew for the life of the session (multi-GB in the field). Two independent defects followed: unbounded retention, and an O(history) `Buffer.concat` in `getReplayData()` that ran on *every* client connect, transiently doubling the process footprint at the moment a user opened the terminal. Current bounds, outermost first: `MAX_FRAME_SIZE` 16MB (wire hard limit) → `REPLAY_PAYLOAD_MAX` 8MB (send cap) → `REPLAY_BUFFER_MAX_BYTES` 8MB (shellper retention, defined `= REPLAY_PAYLOAD_MAX` because nothing above the send cap can ever leave the process) → `RING_SEED_MAX_BYTES` 1MB (Tower ring seed at adoption) → `MAX_PARTIAL_CHARS` 2MB (Tower ring partial, trimmed to half on overflow so the copy amortises instead of running per-call). Byte-driven cuts are ESC-aligned to avoid starting a payload mid-escape-sequence. None of these guarantee a correct screen — they guarantee bounded memory. Since PIR #1354 these caps bound the *fallback and delta paths only*: the happy-path viewer replay is the serialized O(screen) snapshot (next paragraph), which is correct by construction; when the snapshot cannot be produced, the capped raw tail plus the client's post-connect repaint nudge remain the recovery path.

**Clients never see the shellper's REPLAY frame** — a system-shape surprise worth internalising before touching replay. The intuitive model is `shellper → client`, and #1205's own issue body proposed putting a terminal-state emulator "inside the shellper" on that basis. The actual path is `shellper --REPLAY--> Tower (seeds ring + screen mirror) --snapshot/lines--> client`. The shellper's replay is used *only* to seed Tower's per-session state at adoption: the ring buffer gets the `capRingSeed` 1 MiB tail, the `SessionScreen` mirror gets the full (≤8 MB) replay. This is why the O(screen) reconnect emulator (PIR #1354) lives Tower-side — a shellper-side one would deliver nothing to any client. Anything intended to change what a *viewer* sees on reconnect has to change Tower's replay representation, not (only) the shellper's.

**Viewer attach serves the mirror's serialized snapshot, not the raw ring** (PIR #1354). Both the VSCode adapter and the web dashboard attach via `tower-websocket.ts` (and the standalone `TerminalManager` server via the same shared routing, `attach-replay.ts`): a fresh attach — and a resume of a session whose mirror is in the *alternate* buffer, the case a line-delta cannot serve — receives `SessionScreen.serialize()` (screen + both buffers + bounded scrollback, typically KBs regardless of session age), produced under `PtySession.replaySnapshot()`'s flush-until-quiescent `bytesWritten` token loop; the client is attached in the same microtask as the token re-check, so every output byte lands in exactly one of snapshot or live stream. A resume on a *normal*-buffer session keeps the raw `getSince()` line-delta (correct and minimal for scrolling shells). Any snapshot failure falls back to the capped raw-ring replay plus client nudge — never worse than pre-#1354 — and logs `replay-snapshot-fallback session=<id> reason=<no-mirror|flush-timeout|serialize-error|empty-snapshot>` (WARN for desync reasons, INFO for the routine no-mirror case), the field signal for emulation desync. `@xterm/addon-serialize` writes the buffers, the cursor position and most modes but **not cursor visibility (DECTCEM)**; `serialize()` appends `?25l`/`?25h` from the mirror (#1917, via the private `_core.coreService.isCursorHidden`, pinned by a test). Without it, every attach re-showed a cursor the app had hidden, at whatever position it was parked in. An empty addon payload is passed through unchanged so the `empty-snapshot` canary still fires. The guarantee covers the snapshot route only: a normal-buffer delta resume ships raw ring lines and carries DECTCEM only if the toggle falls inside the resume window, and a mirror seeded after a Tower restart reports the cursor visible if the app hid it before the replay tail began (both pre-existing; they self-heal on the next toggle). Cursor style (DECSCUSR) is not serialized either. Anything else a viewer must see after a reconnect has to be checked against what the addon actually serializes.

**Invariants**: (1) never tear down a terminal's registry/DB state (socket unlink, `deleteTerminalSession`) on a raw socket close without first checking whether the shellper process is alive — the close path's cleanup is destructive, and the shellper protocol exists precisely so a lost connection can be re-established; (2) `removeDeadSession` never unlinks the socket of a still-live shellper process — an unlinked socket makes a live shellper unreachable *and* flags it for `killOrphanedShellpers`' kill path, converting a connect failure into a killed conversation; (3) the shellper never emits a frame larger than `MAX_FRAME_SIZE`. Relatedly, `towerStop` polls until the SIGTERMed process exits (SIGKILL after 8s) so `afx tower stop && afx tower start` cannot overlap the old Tower's teardown with the new Tower's adoption pass, and both adoption call sites use `waitForReplay()` rather than reading replay data synchronously (the REPLAY frame usually arrives in a later socket read than WELCOME).

#### Protocol-Behavior Signaling Across Tower Upgrades (#1215)

Shellpers are detached (`session-manager.ts`, `detached: true`) specifically so sessions survive Tower restarts — a Tower upgrade does **not** upgrade already-running shellper processes; they keep executing whatever binary they were spawned from until they exit and get replaced. Tower's client code can therefore be talking to a fleet of shellpers running different wire behaviors simultaneously, for an unbounded period, with no way to force convergence short of killing live sessions.

**When shellper wire *behavior* changes** (not the frame format itself), signal it via a new **optional WELCOME field** that new shellpers set and old ones omit — the pattern established by `lastDataAt` (#1198) and followed by `alwaysSendsReplay` (#1215, `waitForReplay()`'s legacy-timeout short-circuit) — never by bumping `PROTOCOL_VERSION`. `ShellperClient.connect()` treats `shellperVersion < PROTOCOL_VERSION` as a hard handshake rejection (stale shellper); bumping the version for a mere behavior change would reject every still-running old-binary shellper's connection outright, and reconciliation's stale-session sweep then kills it as orphaned — turning a bounded cost (falling back to old behavior for that one peer) into a live-session kill. Reserve `PROTOCOL_VERSION` for genuine wire-incompatible frame-format breaks, where refusing the connection is the correct behavior.

#### Terminal reconnect/replay contract (#1047)

When a WebSocket client attaches, Tower replays the ring buffer as a binary DATA frame **bracketed by `pause`/`resume` control frames** so the client can render the (potentially large) snapshot without counting it against its live-backpressure budget. Every attach then ends its replay, empty or not, with a `replay-complete` control frame (Issue #2119): the web dashboard paints the held replay when it arrives, keeping its 500 ms timer only as the fallback for an older Tower. Clients pass `?resume=<seq>` to request only the bytes after a sequence number (a *delta* reconnect) instead of the full buffer — the dominant cost saver when Tower is hosted remotely and reconnects are frequent. The ring-buffer `partial` (incomplete trailing line) is kept **whole and unbounded** so a full-screen TUI's alt-screen state replays faithfully; per-frame CPU is bounded instead by `pushData` scanning only the new chunk (not re-splitting the accumulated buffer). On the client side, the window that **holds the terminal's size** (Spec 2202, below) forces a redraw shortly after attach (a size-delta resize → SIGWINCH) — a full-screen TUI only repaints on a size *change*, and the connect-time resize can be a same-size no-op; both the web dashboard (`Terminal.tsx`) and the VSCode adapter (`terminal-adapter.ts`) do this, and only while holding. A window that does not hold the size sends no nudge: Tower's snapshot replay is drawn at the real size, and when Tower falls back to the raw ring it redraws the app itself (`PtySession.redrawForViewer()`, the #2164 wiggle without the gate's arm). Under genuine *live* overload, clients **drop** ephemeral output (the app repaints) rather than reconnecting — reconnecting to relieve backpressure re-pulls the same payload and storms.

A client must also **render the replay at the *settled* terminal size, not the connect-time size (#1052)**. VSCode reports a freshly-opened terminal's dimensions in two steps (~120ms apart), so painting the bracketed replay immediately wraps the restored history at a transient width and strands a stale frame in the scrollback (a "ghost" status bar, visible on scroll). The VSCode adapter (`terminal-adapter.ts`) holds all output from `pause` and paints it once via a flush debounced on `setDimensions` (`REPLAY_SETTLE_MS`), so the frame lands at the final width — mirroring the web dashboard's `flushInitialBuffer` (`Terminal.tsx`). Note the lever asymmetry: a PTY-side SIGWINCH (the connect-time redraw above) repaints the app's *current frame* but cannot re-wrap xterm's existing *scrollback*, so wrong-width history must be prevented (render-once-at-settled-size), not patched after the fact.

#### Startup Readiness Barrier (#997)

Tower binds its port and starts serving immediately, but `reconcileTerminalSessions()` (which re-registers persistent sessions in the `workspaceTerminals` map) runs *after* `server.listen()`. To stop the first post-restart read from seeing a half-populated `role → terminalId` map, a monotonic settled-once barrier in `tower-terminals.ts` gates the readers of reconcile's output:

- `getRehydratedTerminalsEntry()` (the shared chokepoint behind `/api/state` and `/api/overview`) and both WS terminal-upgrade routes `await whenStartupReconcileSettled()` before reading the map. The barrier is released in `reconcileTerminalSessions()`'s `finally` (and its early `!_deps` return), with a defensive per-request timeout (`CODEV_STARTUP_READY_TIMEOUT_MS`, default 10s) so a hung reconcile can't wedge serving.
- `isStartupReconcileSettled()` is distinct from `isReconciling()` (which is false both before and after reconcile): it flips false→true once and stays true. `GET /health` exposes it as `ready` — **liveness** (`status: 'healthy'`, port up) stays separate from **readiness** (reconcile complete).

**Invariant for new Tower-startup work**: any endpoint that reads `workspaceTerminals` to build a response should route through `getRehydratedTerminalsEntry` so it inherits the gate, rather than reading the map directly.

#### Boot Readiness Gate (#1261)

The #997 barrier gates one dependency (reconcile's output) for the readers that name it. Every *other* boot dependency was still unguarded, and the largest of them was `initInstances()` — which sets `tower-instances.ts`'s `_deps` and was the last step of the boot sequence. Requests landing before it got whatever a half-wired Tower could produce: `DELETE /api/terminals/:id` returned **404 for a terminal that existed**, because `killTerminalWithShellper()` returns a bare `false` when `_deps` is null and the route reads that as "not found". The window scaled with disk state — the #1227 husk sweep and #1238 log sweep ran inside it — so a log-heavy machine failed deterministically while CI stayed green.

The fix inverts the default from "serve whatever we have" to "serve nothing until wired":

- The port still binds first. It is the single-Tower mutex (a second `afx tower start` needs `EADDRINUSE`) and what every readiness probe connects to.
- `tower-server.ts` holds each request in `http.createServer` until `bootSequence()` calls `markBootComplete()`; held requests get 503 + `Retry-After` if boot exceeds `BOOT_READY_TIMEOUT_MS` (20s), so a hung boot fails loud instead of hanging clients forever.
- `markBootComplete()` fires as soon as the *dependencies* are wired (through `initCron()`). Maintenance and background services — husk sweep, log-retention sweep, `initTunnel()` — deliberately run **after** it. Gating readiness on `initTunnel()` in particular would make an unreachable cloud endpoint look like a broken local Tower.

This also makes `afx tower start`'s readiness signal honest: it polls `/api/status` for a 200, which the pre-fix Tower returned during the window (`getInstances()` returns `[]` when `_deps` is null).

**Invariant for new Tower-startup work**: anything a request handler depends on must be wired *before* `markBootComplete()`; anything else (sweeps, timers, remote connections) goes after it. Do not add work between `server.listen()` and the gate.

**Second line of defence**: `instancesReady()` lets routes distinguish "not wired yet" from "no such thing" — the `_deps`-dependent terminal-delete paths answer 503 rather than 404 or a lying 204. Unreachable while the gate holds, and deliberately so: the failure mode if it is ever bypassed should be honest.

#### Wire Protocol

Binary frame format: `[1-byte type] [4-byte big-endian length] [payload]`

| Type | Code | Direction | Purpose |
|------|------|-----------|---------|
| DATA | 0x01 | Both | PTY output / user input |
| RESIZE | 0x02 | Tower->Shellper | Terminal resize (JSON: cols, rows) |
| SIGNAL | 0x03 | Tower->Shellper | Send signal to child (allowlist: SIGINT, SIGTERM, SIGKILL, SIGHUP, SIGWINCH) |
| EXIT | 0x04 | Shellper->Tower | Child process exited (JSON: code, signal) |
| REPLAY | 0x05 | Shellper->Tower | Replay buffer dump on connect |
| PING/PONG | 0x06/0x07 | Both | Keepalive |
| HELLO | 0x08 | Tower->Shellper | Handshake (JSON: version) |
| WELCOME | 0x09 | Shellper->Tower | Handshake response (JSON: required `version`, `pid`, `cols`, `rows`, `startTime`; optional post-v1 additions `lastDataAt`, `alwaysSendsReplay`, and the spawned `command`/`args` — the authoritative identity, PIR #1475) |
| SPAWN | 0x0A | Tower->Shellper | Restart child process (JSON: command, args, cwd, env) |

Max frame payload: 16MB. Unknown frame types are silently ignored.

#### Auto-Restart (Architect Sessions)

Architect sessions use `restartOnExit: true` in `SessionManager.createSession()`:
- On child exit, SessionManager increments restart counter
- After `restartDelay` (default: 2s), sends SPAWN frame to shellper with original command/args
- `maxRestarts` (default: 50) prevents infinite restart loops
- Counter resets after `restartResetAfter` (default: 5min) of stable operation

#### Architect Role Prompt Injection

All architect sessions (at all 3 creation points) receive a role prompt injected via `buildArchitectArgs()` in `tower-utils.ts`. This function:

1. Loads the architect role from `codev/roles/architect.md` (local) or `skeleton/roles/architect.md` (bundled fallback) via `loadRolePrompt()`
2. Writes the role content to `.architect-role.md` in the project directory
3. Delegates the CLI-specific injection to the configured `HarnessProvider` (`agent-farm/utils/harness.ts`, Spec 591): claude `--append-system-prompt`, codex `-c model_instructions_file=`. (The built-in `gemini` `GEMINI_SYSTEM_MD` provider was retired in #1338; retained-access users wire it back as a custom harness — see Supported Harnesses below.)

**Three architect creation points** where role injection is applied:
- `tower-instances.ts` → `launchInstance()` (new project activation)
- `tower-terminals.ts` → `reconcileTerminalSessions()` (startup reconnection with auto-restart options)
- `tower-terminals.ts` → `getTerminalsForWorkspace()` (on-the-fly shellper reconnection)

#### Builder Prompt: Protocol & Template Delivery (#1011)

Framework files (protocol docs, templates) live in the package skeleton (resolver tier 4) and are not guaranteed on disk in a fresh install, so builder-facing prompts must not fetch them by literal `codev/...` path. They are *delivered* through resolver-aware channels instead:

- **`{{protocol_reference}}`** — `buildPromptFromTemplate` (`agent-farm/commands/spawn-roles.ts`) fills this context variable by reading the protocol's `protocol.md` fresh through the four-tier resolver at spawn and inlining it under the prompt's "Protocol Reference (full text)" heading. Nothing is committed into the prompt, so nothing goes stale.
- **`{{> <codev-path>}}`** — a Handlebars-style include directive resolved by the shared `resolveCodevIncludes()` (`lib/skeleton.ts`): it pulls the referenced framework file fresh through the resolver (recursive, depth-guarded, unresolved includes drop to empty). It runs on two channels: at spawn (inside `protocol.md`, e.g. experiment/spike templates) and in porch's `loadPromptFile` (`commands/porch/prompts.ts`) for phase prompts (e.g. the spir/aspir plan template, which carries the machine-readable phases JSON the plan gate requires).

A `codev doctor` audit (`lib/framework-ref-audit.ts`) flags shell-fetch of framework files in a project's local `codev/` overrides; the shipped skeleton is guarded by a CI unit test.

**Every-template-has-a-consumer invariant (#1279).** A file under `protocols/<p>/templates/` is dead code unless some prompt or `protocol.md` delivers it via a `{{> }}` include — nothing else reads `templates/`. #1011 wired three of the nine shipped templates and the rest rotted unreferenced: builders never saw the spec and review templates, and the hand-rolled inline copies that stood in for them had already drifted from the canonical files. `__tests__/template-delivery.test.ts` now enforces both directions (no orphaned template, no dangling include) across both trees, with mutation checks proving the detector fails on a seeded violation. Consequence for authors: adding a template means adding its include in the same change, and ASPIR deliberately ships **no** `templates/` directory — it includes SPIR's, so there is exactly one copy of each template to keep current.

**Pre-review lists (#2057).** `protocols/pre-review-{spec,plan,implement}.md` each hold one "Check before you ask for review" section — the gaps reviewers most often found at that phase — and are included by the builder phase prompts: spec in SPIR/ASPIR `specify.md`; plan in SPIR/ASPIR/PIR `plan.md`; implement in SPIR/ASPIR/PIR/AIR `implement.md` and BUGFIX `fix.md`. They sit at the `protocols/` root, not in a subdirectory, because some enumerators list every directory there as a protocol, `protocol.json` or not (`listAvailableProtocols` in `agent-farm/commands/spawn-roles.ts`, `scripts/measure-prompt-surface.sh`). They are the one place the two trees deliberately differ (`codev/` names Windows and `codev-skeleton/`; the skeleton reads platform-neutral) — the prompts that include them stay byte-identical. `commands/porch/__tests__/air-2057-pre-review-lists.test.ts` pins the text and renders every shipped prompt through porch. The reviewers' prompts (`consult-types/`) do not carry them.

#### Supported Architect Harnesses & Conversation Resume (#929)

**Supported architect harnesses** (Issue #929): claude and codex are supported as architects, selected via `.codev/config.json` (`shell.architect` / `shell.architectHarness`) — the same config-driven mechanism builders use, and the *recommended* one. **The built-in `gemini` harness is retired (#1338)** — Google ended consumer Gemini CLI access (2026-06-18), so `gemini` is no longer a supported built-in builder *or* architect. It **fails closed** at every spawn / launch / reconnect / clean-exit boundary with a retirement message (never a silent claude fallback), and `codev doctor` flags a persisted `gemini` builder/architect config. Retained-access users (Standard/Enterprise or API-key) can still run it only via an **explicit** custom `gemini` harness selected through `shell.builderHarness` / `shell.architectHarness` — a bare auto-detected `gemini` command stays retired; the custom harness reproduces the old `GEMINI_SYSTEM_MD` env injection. (agy, the gemini successor, has no built-in harness, #1063: it runs as an architect through a custom `harness.agy` block and a profile naming it; see *Agent launch records* below.) For an agent's *default* command (its `shell.*` setting), harness auto-detection is **override-aware**: `getArchitectHarness` / `getBuilderHarness` resolve the harness from the override-aware command (`getResolvedCommands` → `cliOverrides` / `TOWER_ARCHITECT_CMD` / config), so a `--architect-cmd codex` / `TOWER_ARCHITECT_CMD=codex` / `--builder-cmd opencode` with no matching harness config still resolves the *non-claude* harness, not claude. (Before #929 it auto-detected from the raw config value only — an override launched the non-claude CLI but resolved the claude harness, re-arming the resume crash-loop below.) An explicit `shell.architectHarness` / `shell.builderHarness` still wins over auto-detection. OpenCode remains builder-only (file-based injection needs an ephemeral worktree). Codex reads project context (`AGENTS.md`) natively, so no architect context-file seam is needed; the `getArchitectFiles` seam #1059 added for gemini was removed with gemini's architect support.

> **Caveat — unrecognized override commands still default to the claude harness (tracked in cluesmith/codev#1062).** `#929`'s override-awareness only covers *recognized* harness commands (claude/codex/gemini/opencode, matched by `detectHarnessFromCommand`). An override command the detector does **not** recognize — e.g. `TOWER_ARCHITECT_CMD=bash`, a wrapper script, or any custom launcher — with **no** explicit `shell.architectHarness` / `shell.builderHarness` falls through `resolveHarness` to the **claude** harness (`harness.ts`, the final `return CLAUDE_HARNESS`). With a stale Claude `.jsonl` present, that can still build `<cmd> --resume <uuid>` for the unrecognized command. This is **pre-existing and narrow** (not a #929 regression — #929 strictly *improved* the recognized codex case) and separable. Mitigation today: set an explicit `shell.architectHarness` / `shell.builderHarness` when using an unrecognized launcher command.

**Architect conversation resume is stored-id-only (#832 / #1145).** Every architect launch path (`launchInstance` main spawn, `add-architect` / sibling reconcile, both shellper restart-bake sites) resolves through `resolveArchitectLaunch`: a session id stored on the workspace-scoped architect row (minted at spawn, pinned via the harness's `session.newSessionArgs`) is resumed only after the harness's optional `session.verifyOwnership` confirms the session file still exists for this cwd (Claude: `~/.claude/projects/<encoded-cwd>/<id>.jsonl`, accepted under either the logical or physical form of a symlinked path). Anything else — no row, no stored id, missing file — spawns fresh with role injection and a newly minted, persisted id. `launchInstance`'s mtime-based jsonl-discovery fallback was **removed** by #1145: on a fresh workspace (`codev adopt` / first touch) it resumed whatever Claude conversation the user last held in that directory — hijacking personal sessions, roleless too, since the resume path skips role injection. Do not reintroduce discovery on any architect path; mtime cannot distinguish an architect's session from a newer personal one in the same cwd. Discovery (`HarnessProvider.buildResume`, newest jsonl by mtime) survives for **builder resume only** (`spawn.ts` `discoverResumeSession`), harness-gated to claude — the gating that fixes the latent crash-loop where a non-Claude harness + a stale Claude `.jsonl` built an invalid `<cmd> --resume <claude-uuid>` invocation and shellper restart-looped to death.

**Builder crash restarts resume the pinned conversation (#1233).** Every Claude-harness builder spawn mints a fresh session UUID (never reused across spawns — #1224) and pins it into the generated `.builder-start.sh` via the harness's `session.newSessionScriptFragment` (`--session-id`). On an unnatural exit (nonzero / signal, bash's 128+N — the jetsam-SIGKILL class from #1227) the wrapper's loop (`buildSessionLaunchLoop`, spawn-worktree.ts) runs `--resume "$codev_session_id"` with a short nudge prompt instead of replaying the spawn prompt into a fresh session; the nudge matters because `--resume` restores the transcript but not a turn — without it an unattended builder idles. Three consecutive fast failures (< `CODEV_LAUNCH_FAST_FAIL_SECS`, default 15s — the unresumable-jsonl / held-id class, #1145/#1149) degrade to a prompt-replay relaunch under a re-minted id; a clean exit keeps #1267's Enter-gated fresh relaunch, also under a new pinned id. The wrapper maintains `.builder-session-id` in the worktree as the current-id surface, and **bash is its sole writer** — after a runtime re-mint no Node/DB copy can be accurate (consumption by `--resume`/recover is #1112's scope; recover still uses `buildResume` mtime discovery today). Harnesses without the script-form session seam (codex/gemini/opencode/custom) generate the historical loop byte-for-byte. The state machine lives in generated bash deliberately: builder PTYs survive Tower restarts, so no Node process is guaranteed to exist at crash time.

**Architect role injection is centralized in `buildArchitectArgs`** (`tower-utils.ts`), the shared helper every architect-launch path routes through — `launchInstance` (fresh), `add-architect` (sibling), shellper reconnect (×2), and the no-Tower `afx architect` (refactored in #929 to call `buildArchitectArgs` instead of duplicating injection). So the architect role is injected on **every** launch path, not just first-activation. (No architect context-file seam exists: claude/codex read project context natively; the gemini-only `getArchitectFiles` seam #1059 introduced was removed when gemini's architect support was dropped.)

#### Agent launch records and profiles (Spec 2178)

**An agent runs what it was started on, read from its launch record and never from current config.** The record is `{ profile, command, harness }`: `profile` is `default`, `one-off` or a profile's name; `command` is argv (an array of words) for a profile or one-off, and the `shell.*` text for a `default`; `harness` is null only for a `default` whose command names none (it then resolves from the recorded command, as before records). It is written at every start, and it is what a crash relaunch, a clean-exit rerun, a Tower-restart re-bake, a recreated sibling, `afx spawn --resume`, `afx workspace recover`, `afx refresh`, the sign-in gate and the mailbox's screen-profile tier read. A new launch path or harness reader takes the record; reading `shell.*` or `getArchitectHarness(workspace)` for a running agent is the bug this replaced.

- **Where it lives.** An architect's is three columns of its `architect` row (`profile`, `harness`, `command` as JSON; migration `AGENT_LAUNCH_SCHEMA_VERSION`), written in the same statement as the row. A builder's is `.builder-launch.json` in its worktree, because `afx workspace stop` deletes every builder row. A moved workspace (`afx workspace export`/`import`) keeps a profile's or one-off's record and not a `default`'s, which names the source machine's `shell.*` command: export omits an architect's, and import disowns a builder's, whose file travels with its worktree. A start the sign-in gate holds records what was chosen for it as it is held (the hold is in Tower's memory), so a row may have a record and no terminal or conversation: that is an architect that has yet to start (`servers/architects-not-started.ts` words it for every list of architects), and #1150's pruning of dead siblings leaves it alone. `profile` NULL, or no file, means *unrecorded* (started before records): such an agent starts on the workspace default with one notice and is recorded then. A record that exists and cannot be read refuses a start and configures no relaunch; it is never taken for unrecorded.
- **One resolver each.** `servers/architect-launch.ts` `architectLaunchFor` serves every Tower architect launch and relaunch; `builderLaunchFor` in `commands/spawn.ts` serves every builder. Both use `utils/launch-profiles.ts`: the config shape, `resolveLaunchChoice` (R3's person's flag and the refusals a to h, before anything is created) and `recordedLaunchRefusal` (the same checks again when a recorded profile starts, so an imported record or an uninstalled program refuses loudly).
- **Profiles** are the top-level `profiles` block of `.codev/config.json` (`{ command, harness, for, choose }`), from the machine, workspace and per-engineer layers: a name in a higher layer replaces the lower entry whole and `null` removes it. Chosen with `--profile`, or a one-off with `--cmd` and `--harness`, on `afx spawn`, `add-architect` and `workspace start`; `afx profiles` lists them with a verdict. A profile is argv: never handed to a shell, nothing expanded; a builder's launch script quotes each word.
- **What is read again.** Only a custom harness's `harness` block, at each launch: how to drive the program, not which. A block that is gone stops a relaunch (`LaunchHarnessGoneError`) rather than running the command on another harness.
- **`TOWER_ARCHITECT_CMD`** (tests and CI) stands in for a `default` architect's command at every launch and is never recorded.
- **Mixed versions.** The CLI reads the liveness route's `schemaVersion` before asking Tower for a profile: an older Tower would ignore the choice and start the default.
- **What is shown** is the profile and harness (`AgentLaunchFields` on the overview, `/api/state` and the workspace's terminals; `launchLabel` in the sdk; `launchTag` gives the dashboard's and the workspace views' tag, the icon of the program the agent runs (`LaunchIcon`, its words in the icon's title and accessible name; Claude Code's, Codex's and Gemini's icons are Claude's, OpenAI's and Gemini's own marks, copied unchanged from Simple Icons with its source, version and licence beside each, Issue #2257; any other program a hexagon) on every agent with a record, `default` included, never `unrecorded`, Issue #2229 by the owner's ruling; `launchWord` gives the VS Code tree's, whose descriptions hold text only: the profile's name, never `default` or `unrecorded`, Issue #2226; `afx status` prints nothing for an unrecorded agent), never the command, which may hold arguments a person would not want printed. On `/api/state` the recorded harness is `launchHarness`: `harness` there is the one Tower sees running, by which the conversation view is offered (Spec 2136).

#### Multi-Architect Support (Spec 755 / Spec 786)

A workspace can host more than one architect terminal. Each architect has a stable name (`main` for the workspace's default; siblings via `afx workspace add-architect`). The primary use case is letting a sibling architect drive a focused workflow without monopolising `main`.

**Identity flow**:
- Every architect terminal Tower spawns has `CODEV_ARCHITECT_NAME` injected into its env (see all three creation points above + Spec 786 Phase 2 which re-injects on shellper auto-restart).
- `afx spawn` reads the variable and tags the new builder row with `spawned_by_architect = <name>`.
- `afx send architect` from a builder uses the recorded name (via `tower-messages.ts:320-342`'s spawning-architect chain) to route back to the correct architect; falls back to `main` when the spawning architect is gone (Spec 786 OQ-A).
- `afx send architect:<name>` is the explicit-target form inside a workspace; works from any sender (a builder may name only its own spawning architect).
- `afx send <workspace>:architect:<name>` names an architect in another workspace on the Tower (Spec 1940); see "Address Resolution" under Inter-Agent Messaging.

**Lifecycle (Spec 786 Phase 3 / OQ-B)**:
- **Add**: `afx workspace add-architect [--name <name>]`. Validator at `utils/architect-name.ts` enforces `[a-z][a-z0-9-]*` (max 64), rejects `main` as reserved (Spec 786). Auto-numbers via `autoNumberArchitectName` when `--name` is omitted (smallest unused `architect-<N>` integer ≥ 2).
- **Remove**: `afx workspace remove-architect <name>` (also dashboard close-X + VSCode right-click). Server refuses `main`. Removing an architect with in-flight builders proceeds — builders fall back to `main` routing. The registry deletes ARE the removal (Issue #1150): a failed DB delete is surfaced as an error with retry guidance, not swallowed, and a remove of a name with no live terminal purges any stale registration row directly — the recovery path for zombie rows however they arose.
- **Graceful stop**: `afx workspace stop` sets the `intentionallyStopping` flag (`tower-instances.ts`) so the six cascaded exit handlers (4 in `tower-instances.ts`, 2 in `tower-terminals.ts`) skip the `setArchitectByName(workspacePath, name, null)` call. Sibling rows in `state.db.architect` survive the stop, scoped by `workspace_path`.
- **Graceful start**: `launchInstance` creates `main` if absent (gate changed from `entry.architects.size === 0` to `!entry.architects.has('main')`), then iterates persisted siblings via `getArchitects(resolvedPath)` — workspace-scoped (Bugfix #826) — and re-spawns each via `addArchitect`. Critical ordering: main FIRST (otherwise `addArchitect`'s `size > 0` guard rejects the sibling spawn). The workspace scoping prevents architects registered in workspace A from leaking into workspace B at launch — schema-level isolation rather than per-call-site guards. **Sibling respawn is liveness-gated (Issue #1150)**: a persisted row is respawned only with evidence it's real — a matching `terminal_sessions` row, or a resumable session artifact per `siblingRegistrationIsLive` (`tower-utils.ts`, reusing #1145's `session.verifyOwnership`; session-less harnesses like codex are exempt because their respawn is always fresh). Rows with neither are pruned, not resurrected — the fix for removed architects reappearing after recovery events (stale rows from pre-#1118 wrong-file deletes, #1118 consolidation re-inserts of stale snapshots, or WAL loss under the old `synchronous = NORMAL`).
- **Crash recovery**: rows in `terminal_sessions` survive because Tower didn't clean them up; `reconcileTerminalSessions()` reconnects via shellper sockets.
- **Permanent exit** (max-restart exhaustion): exit handlers run WITHOUT the intentional-stop flag set, so `setArchitectByName(workspacePath, name, null)` fires and the row is auto-deleted (Spec 786 OQ-B — `state.db` mirrors reality).
- **Stop-all** (`tower-routes.ts:handleWorkspaceStopAll`): explicit "tear everything down" — full wipe of `terminal_sessions` and per-workspace `state.db.architect` rows. Semantically distinct from `stopInstance` which preserves sibling registration.

**Persistence layers** (the two tables are desired state vs runtime state — an architect identity spans many terminal instances over its life):
- `architect` (global.db) — durable per-architect registration, i.e. **desired state** ("this workspace should have this architect"). Schema: `(workspace_path TEXT NOT NULL, id TEXT NOT NULL, pid, port, cmd, started_at, terminal_id, session_id)` with composite primary key `(workspace_path, id)` (Bugfix #826 migration v11; `session_id` added by #832 for conversation resume). Workspace scoping is part of the schema: the same architect name (e.g. `main`) can exist in multiple workspaces without collision, and queries scoped to one workspace's `workspace_path` cannot return rows from another. `pid`/`port` persist as `0` (Spec 755 limitation); the live values come from Tower's `PtySession` only. Consumers must not treat row existence alone as truth — respawn is liveness-gated (Issue #1150, above).
- `terminal_sessions` — global runtime session registry, i.e. **runtime state** (one row per live terminal instance). Wiped on graceful stop (`stopInstance` and `stop-all`); preserved on crash. Reconciliation reads `role_id` to re-key the in-memory architect map. Not used as a workspace-scoping signal — the architect table carries that directly.

**Migration history**:
- v9 (Spec 755): rebuild architect table as TEXT primary key, rekey to 'main'.
- v11 (Bugfix #826): add `workspace_path` to architect, backfilling from `global.db.terminal_sessions` via ATTACH. Disambiguation uses `architect.terminal_id` as the primary key (matches one unique terminal_session row) with `role_id` as the fallback — for users already hit by the v3.1.1 leak whose `state.db.architect` has names appearing in MULTIPLE workspaces' terminal_session rows, this ensures each architect row is migrated to its LEGITIMATE workspace (the one whose terminal_session has the matching session UUID). Orphans (architects with neither match) are dropped.
- In-memory `WorkspaceTerminals.architects: Map<string,string>` — name → terminal id. Rebuilt on every `launchInstance`/reconciliation.

**Surface enumeration (Spec 786 Phase 5)**:
- Tower `/status` API emits ONE terminal entry per architect (replacing the Spec 755 v1 collapse to a single `'Architect'` entry). Each entry carries: `type='architect'`, `id` (tab id — `'architect'` for main, `'architect:<name>'` for siblings per Spec 761's deep-link convention), `label`, `architectName`, `pid` (live from PtySession), `terminalId` (actual session id).
- `loadState()` populates `DashboardState.architects[]` sorted main-first, with the scalar `state.architect` shim pointing at `architects[0]` for backward compat.
- `afx status` enumerates ALL architects (Tower-up: name + PID + port + terminal id; Tower-down: name + cmd, with `"Tower not running — PID/port not available"` note).

**Dashboard surfaces**:
- Right-pane tabs (builders, shells, file annotations) carry close buttons via the existing `TabBar.tsx` + `closable` flag.
- Left-pane architect tab strip (`ArchitectTabStrip.tsx`) shows one tab per architect. `main`'s tab is non-closable; sibling tabs render a close button that triggers a confirmation modal (informational list of in-flight builders; remove proceeds regardless per OQ-A). Phase 4 of Spec 786.
- Spec 786 / Issue #764: when only one architect is registered (N=1), the tab label is the literal `'Architect'` rather than the internal `'main'` identifier. When N>1, labels use the architect name. The `architectName` property carries identity for deep-link/persistence regardless of label.

**VSCode extension (Spec 786 Phase 6 + Spec 823 Phase 4)**:
- The Workspace sidebar has an expandable "Architects" tree section (replacing the pre-786 singleton "Open Architect" row). One child per architect. Click → opens that architect's terminal.
- `terminal-manager.ts` keys terminal slots by architect name (`architect:${name}`), not the pre-786 singleton `'architect'`. Each architect gets its own VSCode terminal.
- Right-click context menu on a sibling entry → "Remove Architect" (gated on `viewItem == workspace-architect-sibling`; `main` uses `'workspace-architect-main'` and gets no remove option).
- `codev.referenceIssueInArchitect` (Backlog inline button) always targets `main` regardless of how many siblings exist — preserves the pre-786 Backlog UX.
- **Spec 823**: the tree auto-refreshes when an architect is added or removed from outside VSCode (CLI, dashboard close-button, mobile TabBar). Tower emits an `architects-updated` SSE notification from every successful add/remove path; `WorkspaceProvider` subscribes via its existing `connectionManager.onSSEEvent` callback and fires `changeEmitter` on a matching envelope. Same JSON-envelope-on-`data:` shape as `codev-config-updated`, no workspace filter at the SSE-subscriber layer.

#### Tower SSE Event Conventions

Tower fans events to subscribers via an SSE stream. The shape convention (used by `codev-config-updated`, `architects-updated`, and `builder-spawned`):

- Events ride the generic `notification` SSE event type — no per-event-type `event:` name on the SSE wire. The SSE-client-level `type` is always `''`; the real event-type lives inside the JSON envelope at `data.type`.
- Subscribers parse the `data:` JSON in a `try/catch` to swallow malformed payloads, then match `envelope.type === '<known>'` to decide whether to act.
- `NotifyFn` shape (`codev-config-watcher.ts:19-24`): `{ type: string; title: string; body: string; workspace?: string }`. `body` is `JSON.stringify({ workspace })` for events that are workspace-scoped.
- `ctx.broadcastNotification` is available directly on the `RouteContext` for route handlers; standalone modules (like the worktree config watcher) wire their own notifier via a setter (`setWorktreeConfigNotifier`).

#### Builder Gate Notifications (Spec 0100, replaced by Spec 0108)

As of Spec 0108, porch sends direct `afx send architect` notifications via `execFile` when gates transition to pending. The `notifyArchitect()` function in `commands/porch/notify.ts` is fire-and-forget: 10s timeout, errors logged to stderr but never thrown. Called at the two gate-transition points in `next.ts`.

> **Historical note** (Spec 0100): Gate notifications were originally implemented as a polling-based `GateWatcher` class in Tower (`gate-watcher.ts`), which polled porch YAML status files on a 10-second interval. This was replaced by the direct notification approach in Spec 0108. The passive `gate-status.ts` reader is preserved for dashboard API use.

#### Initial Terminal Dimensions

Shellper sessions are spawned with `cols: 80, rows: 24` (standard VT100 defaults) before the browser connects. The first window to report its fit takes the size (rule 3 below), and the holder's post-replay nudge makes the app redraw at it.

#### One size, one holder (Spec 2202)

A terminal has one PTY and therefore one size, but may be open in many windows (tabs, devices, the dashboard and VS Code, `afx attach`). **One window holds the size at a time, or none does**; only the holder's fit is applied. `SizeHolder` (`terminal/size-holder.ts`), one per `PtySession` (`session.sizes`), decides it and is the only path into `PtySession.resize()` for windows, so #1482's commit-on-success is untouched. The rules:

1. A window's `resize {cols, rows}` (always the size its own space would fit, never the grid it draws) applies only if it holds the size or **nobody** does (it then holds it); otherwise it is recorded as that window's `wants`.
2. A window takes the size when the person uses it: `take {cols, rows, reason}` (`focused` on click/tap/focus, `asked` on the *Use this window's size* button and VS Code's command), or **typing**, which Tower sees itself: a data frame with anything left after `stripTerminalReplies` and `stripMouseReports` (`isPersonInput`, signal only) makes its sender the holder at the size it last sent. Old clients therefore take it by typing too.
3. A window nobody sees (a hidden pane, or a terminal the conversation view covers, which is `Terminal`'s one `covered` prop, Spec 2136 R2.6) sends nothing; it reports its fit when shown, which takes the size from nobody. A window attached without a snapshot, or with a snapshot of a screen Tower rebuilt from a replay after a restart (`PtySession.screenRebuilt`, until the app has drawn at a new size), is owed a redraw of the app (`PtySession.requestRedraw`, a one-row resize and back); Tower holds it until that window first reports a size, so an unseen window never resizes the terminal, which would end the conversation view's live card on every page. The holder leaving (`left`) leaves nobody holding and the size unchanged.
4. The refresh button sends `redraw {}` (Issue #2210), from any window, holding the size or not: it takes no size. Tower runs the same wiggle, never within 1 s of a person's typing nor twice within 4 s (requests meanwhile share one), and clears the screen just before the app's first output after the shrink, when that output draws in place (`drawsInPlace`; the bytes from `SessionScreen.clearSequence`): an app that sends the cursor home or erases the screen before it moves up or writes (Claude Code) redraws its whole screen, so the screen is only erased and the scroll history gains nothing; an app that moves up or writes first (Ink's bottom-up erase) redraws part, so what the screen shows is pushed into the scrollback first (`howItRedraws`; an answer that has not shown which yet is held back, at most 512 bytes or until the redraw ends). It goes through `onPtyData`, so the mirror, the ring and every window connected through Tower get it (`afx attach` reads the session process directly and gets only the app's redraw): rows of an earlier frame that a narrowing wrapped out of the app's reach go with it. An app that answers nothing keeps its screen.
5. Tower sends every window `size {cols, rows, holder: 'you'|'other'|'none', by?}` before its replay and on every change; `by` is a label from a fixed list (`viewer-label.ts`), never raw User-Agent text.
6. A window that does not hold the size draws the real size instead of re-wrapping: the dashboard shrinks the font (floor 8 px, then scrolls) or draws smaller sizes top-left, with a one-line notice (`SizeLine.tsx`); VS Code overrides its dimensions when the real size fits its panel (it cannot draw larger); `afx attach` cannot shrink and shows nothing. The dashboard and VS Code (when the real size fits its panel) write the replay at the real size before changing their own grid, so a replay drawn at another size is never re-wrapped.
7. `afx attach` is not connected through Tower: it takes through `POST /api/terminals/:id/resize {viewer, kind: "attach"}` as holder `attach:<id>` (the colon keeps it apart from socket viewer ids), releases on a clean detach with `DELETE /api/terminals/:id/viewers/:viewer`, and an unreleased hold lapses 10 minutes after its last take (`lapsed`). A REST resize without `viewer` (the sdk, an older attach) sets the size and leaves nobody holding (`api`).

Holders live in Tower's memory only; after a restart nobody holds, and the first window to report takes it. Every change is one log line, `[terminal-size] <id> 120x40 holder=dashboard "Chrome on macOS" (v3): typed`, and `GET /api/terminals/:id/viewers` reports the windows, each one's `wants`, the holder, and who set the size, how and when. A client of an older Tower sees no `size` frame before `replay-complete` and behaves as before (legacy mode). The #2164 repaint nudge is not a size event; windows are told nothing about it. Nor is Tower's moment of width for the account dialog (Spec 2320, `PtySession.widen`, which shares the nudge's flag): no window is told, a window's own resize meanwhile applies and stands, and the requested size comes back as the nudge's does.

#### Security

- **Unix socket permissions**: `~/.codev/run/` is `0700` (owner-only). Socket files are `0600`.
- **No authentication protocol**: Filesystem permissions are the authentication mechanism.
- **Input isolation**: Each shellper manages exactly one session. No cross-session access.
- **PID reuse protection**: Reconnection validates process start time, not just PID.

#### Session Naming Convention

Each session has a unique name based on its purpose:

| Session Type | Name Pattern | Example |
|--------------|--------------|---------|
| Architect | `architect:{name}` (Spec 786) | `architect:main`, `architect:sibling`, `architect:architect-2` |
| Builder | `builder-{protocol}-{id}` | `builder-spir-126` |
| Shell | `shell-{id}` | `shell-U1A2B3C4` |

#### node-pty Terminal Manager (Spec 0085, extended by Spec 0104)

All terminal sessions are managed by the Terminal Manager (`packages/codev/src/terminal/`), which multiplexes PTY sessions over WebSocket. As of Spec 0104, PtySession supports two I/O backends: direct node-pty (non-persistent) and shellper-backed (persistent via `attachShellper()`).

```bash
# REST API for session management
POST /api/terminals              # Create PTY session
GET  /api/terminals              # List sessions
DELETE /api/terminals/:id        # Kill session
POST /api/terminals/:id/resize   # Resize (cols, rows[, viewer, kind]) -> 200 applied | 409 RESIZE_DROPPED | 404 | 400
GET  /api/terminals/:id/viewers  # Who holds the size, each window's wanted size (Spec 2202)
DELETE /api/terminals/:id/viewers/:viewer  # afx attach releasing its hold (Spec 2202)
PATCH /api/terminals/:id/rename  # Rename shell session (Spec 468)

# WebSocket connection per terminal
ws://localhost:4100/ws/terminal/<session-id>
```

**Hybrid WebSocket Protocol** (binary frames):
- Frame prefix `0x00`: Control message (JSON: resize, take, size, ping/pong, …)
- Frame prefix `0x01`: Data message (raw PTY bytes)

**PTY Environment** (critical for Unicode rendering):
```typescript
const baseEnv = {
  TERM: 'xterm-256color',
  LANG: process.env.LANG ?? 'en_US.UTF-8',  // Required for Unicode rendering
};
```

`TERM` is enforced at the spawn chokepoint, not left to callers (#1920): `withPtyTerminalType()` (`lib/agent-env.ts`) overwrites `TERM` with `PTY_TERMINAL_TYPE` (`xterm-256color`) in the shellper config, both shellper relaunch `SPAWN` frames, and the non-shellper `PtySession.spawn`. node-pty derives `TERM` from its `name` only on POSIX; on Windows a ConPTY child sees only the env's `TERM`, and claude with no Unicode signal (`TERM=xterm-256color`, `WT_SESSION`, `TERM_PROGRAM`, …) draws ASCII fallbacks — a `>` composer marker followed by U+00A0. The claude gate profile accepts that marker too (`CLAUDE_COMPOSER_MARKER` in `gate-profiles.ts`: `❯`/`›`, or `>` followed by a space, NBSP or end of line), so sessions already drawn in fallback mode still deliver. codex keeps the strict `COMPOSER_MARKER`.

**Ring Buffer**: Each session maintains a 1000-line ring buffer with monotonic sequence numbers for reconnection replay. On WebSocket connect, the server replays the full buffer. Non-browser clients can send an `X-Session-Resume` header with their last sequence number to receive only missed data (browsers cannot set custom WebSocket headers).

**Disk Logging**: Terminal output is logged to `.agent-farm/logs/<session-id>.log` with 50MB rotation.

### State Management

Agent Farm uses SQLite for ACID-compliant state persistence. Issue #1118 consolidated
everything into **one user-global database** (`~/.agent-farm/global.db`); the per-workspace
`.agent-farm/state.db` file was retired (its cwd-dependent location caused architect state to
"disappear" across Tower restarts). `getDb()` and `getGlobalDb()` both return the single global
connection.

#### Dashboard State tables (in `global.db`)

`architect`, `builders`, `utils`, and `annotations` (formerly in `state.db`) live in `global.db`.
`architect` and `builders` are keyed by a composite `(workspace_path, id)` so the same name/id
can exist in multiple workspaces (a builder id is `<protocol>-<issueNumber>`, unique per repo but
reused across repos); `utils`/`annotations` are UUID-keyed. `state.ts` reads/writes them via
`getDb()`; the one-time on-disk migration of legacy `state.db` files lives in
`db/consolidate.ts` (marker-gated boot one-off + the manual `afx db consolidate <path>`). See
`packages/codev/src/agent-farm/db/schema.ts` (`GLOBAL_SCHEMA`, migration v14) for the full schema.

`attention_thread` (migration v30, Spec 2209) holds the questions the owner asks on Attention items
and the architects' answers: one row per question or answer, keyed by `workspace_path`, the item's id
and the question's number, with who, the text, when, and for a question the page's request id and the
inbox message it was sent as. Rows are only ever added, and `afx workspace remove` keeps a workspace's
(see the Attention log, below). Outside the decisions file the tab keeps state here and in that log alone
(see Attention View).
It also holds the owner's requests to `main` (Spec 2269): rows whose item id is `request.<8 hex>`, an id
Tower draws (again, inside the recording transaction, while the workspace already has it) and the
decisions file may not use. A request's Done is a row of its own in `attention_request_done`
(migration v32: `workspace_path`, `item_id`, `at`; insert-only), not a new `kind` here: widening this
table's CHECK would be a table rebuild, and an older reader would misread a `done` row. Every request
query takes the index by the range `item_id >= 'request.' AND item_id < 'request/'`, never a `LIKE`.
The owner's Track on a request (Spec 2299) is a row in `attention_request_tracked` (migration v33:
`workspace_path`, `item_id`, `answers`, `at`; insert-only, one per press that covers more answers than
the last). What is **set aside** is worked out, never stored: a request with a Track row, not done, whose
recorded answers (superseded ones included) are no more than its latest Track covered. So a new answer
brings a request back with no write, and an answer that arrived before the press reached Tower keeps it
in the open list. `openRequestCounts` leaves what is set aside out of both its counts, waiting and responding.
Removal deletes the Track rows and keeps the other two tables' (see the Attention log, below); path
canonicalization moves Done and Track rows with `UPDATE OR IGNORE`.

Architect follow-ups (`followup.<8 hex>`) live in `attention_followup` and
`attention_followup_post`, separate from request turns and item QA. The opener and due instant live
on the topic; news and owner replies append to it. A due claim and its inbox insert share a
transaction, as do owner Done and its one notice. The due sweep starts after reconcile, skips stopped
workspaces and imported copies, and never tells the Machine Manager. Removal rekeys the topic to
the kept history; export carries it and its due marker, not the inbox. See [Spec 2462](../specs/2462-attention-an-architect-can-ope.md).

**The Attention log** (migration v34, Spec 2303; every read and write in `db/attention-log.ts`) keeps what
the decisions file loses when the hub reduces an item to one line. `attention_item` is one stay of an item
on the open list (`first_seen_at`, `left_at`, `closing_line`: its line in `## Ruled`); `attention_item_text`
each different text it had; `attention_item_ruling` each thing that stood under its word line, with its
route, `tab` or `file`, and `lifted_at` once it was taken out. Requests and questions are read from
`attention_thread` and `attention_request_done` where they are, with no second copy. Rows are only added,
but for `left_at`, `closing_line` and `lifted_at`; there is no expiry, and nothing deletes. `afx workspace
remove` moves the workspace's rows, in those two tables as well, to the key `removed:<uuid>`, which no
absolute path can be, and records its path and name in `attention_removed_workspace`; so a workspace made
later at the same path has none of them. **A `workspace_path` in these tables may therefore be no path**
(`isRemovedWorkspaceKey`): the canonicalization step leaves such a key alone, and a new reader must too.

`owner_settings` (migration v28, Spec 2136) holds settings that belong to the person who owns the
machine rather than to a workspace: one row per key, no row meaning the default. Its one key today is
`conversation-view` (`on`/`off`). Migration numbers are taken in merge order: Spec 2136 had numbered
this step v26, then v27, and renumbered it on each merge of main that took the number first (Spec 2104
v26, Spec 2125 v27). A live Tower already holding the marker would have skipped the step and never made
the table; `peer-storage-migration.test.ts` fails a merge where two steps record one number.

Spec 2296 adds five tables in one step (migration v35, after Spec 2303's log took v34; `ATTENTION_CHANGES_SCHEMA` and
`NOTIFICATIONS_SCHEMA` in `db/schema.ts`). `attention_seen` holds each item last compared, by
`workspace_path`, `kind` and id: a few digests and counts of its state, never its words, its title (a
closed item's line needs it), and one row for the workspace itself (compared before, and whether its
file could be read). `attention_changes` holds each change found: when, the item, what happened, a
`detail` (a ruling's word, a first look's counts), the inbox message naming it and `told_at`, set once
and never cleared; told ones go after 30 days, untold ones only with their workspace. `notifications`
holds each one sent (sender `manager`, `person` or `tower`, the item or none, title, words, `ended_at`
for Tower's own), `notification_targets` each browser with notifications on (a random id, its name,
the channel `browser-tab`), and `notification_shows` one row per notification and browser (unique on
the pair): `taken`, `shown`, `failed`, `pressed` or `closed`, and the channel, `page` for a browser
that is not on. The workspace-keyed ones are in `WORKSPACE_TABLES` and go with `afx workspace remove`.

#### Imported workspaces and copy state (Spec 2104)

`afx workspace export` writes one archive of a workspace (`commands/workspace-export.ts`; the
format, reader and writer in `lib/workspace-archive/`, the selection in `lib/workspace-export/`):
the folder, its `known_workspaces`, `architect`, `builders` and `cron_tasks` rows without runtime
columns, its Attention history (Spec 2303: `rows.json`'s optional part `attention`, absent when nothing is
logged or with `--no-attention-history`; a reader older than the part refuses an archive that has it), and
its agents' Claude Code transcripts chosen per session by their recorded `cwd`. It
opens `global.db` read-only and never migrates it, so it reads schema v17 onward. `afx workspace
import` (`commands/workspace-import.ts`) validates the archive and rows, writes the folder and the
conversation folders by exclusive create, then calls Tower's import route
(`servers/workspace-import.ts`), which writes the rows, the import record and one held first message
per architect (sender `af-import`) in one transaction. The workspace keeps its absolute path on the
new machine; nothing rewrites paths.

- **`workspace_imports`** (migration v26): one row per imported workspace, keyed by
  `workspace_path`: `source` (JSON `{towerId, towerSlug, hostname}` of the Tower it came from),
  `exported_at`, `imported_at`, `archive_sha256`, `conversation_folders` (JSON array of the folders
  the import created, which `afx workspace remove` of a copy deletes), `trust_offer` (the paths the
  source's Claude Code trusted, NULL for none) and `trust_answered_at` (the trust offer is made once,
  at import or at the next `afx workspace start` on a terminal), and `cutover_at`.
- **`imported_from`** on `architect` and `builders`: JSON `{towerId, towerSlug, hostname,
  exportedAt}`, NULL for a row that did not come by import, kept after cutover as its origin. Every
  writer of those tables keeps it (no `INSERT OR REPLACE`, which would drop it).
- **A copy** is a workspace with a `workspace_imports` row and `cutover_at` NULL;
  `workspaceCopyOf()` in `state.ts` is the one reader. It drives the label (`copyOf` on Tower's
  workspace APIs and `afx workspace list --json`; wording in `codev-types` `workspace-copy.ts`), the
  cron hold (`cronHold()` in `tower-cron.ts`: a copy's tasks, `@startup` included, do not fire, and
  a copy state that cannot be read holds them too), the send refusal (`STOPPED_IMPORTED` for a
  stopped imported builder of a copy; `importedBuilderOfCopy()` in `state.ts`) and the warning on
  `afx spawn --resume`. `afx workspace cutover` sets `cutover_at` through Tower's cutover route,
  which runs each `@startup` task once and queues a message to each architect (sender
  `af-cutover`). It never contacts the source Tower. The import and cutover routes refuse a request
  that comes through Codev Cloud's tunnel.

#### State Operations (from `state.ts`)

All state operations are synchronous for simplicity:

| Function | Purpose |
|----------|---------|
| `loadState()` | Load complete dashboard state |
| `setArchitect(state)` | Set or clear architect state |
| `upsertBuilder(builder)` | Add or update a builder |
| `removeBuilder(id)` | Remove a builder |
| `getBuilder(id)` | Get single builder |
| `getBuilders()` | Get all builders |
| `getBuildersByStatus(status)` | Filter by status |
| `addUtil(util)` | Add utility terminal |
| `removeUtil(id)` | Remove utility terminal |
| `addAnnotation(annotation)` | Add file viewer |
| `removeAnnotation(id)` | Remove file viewer |
| `clearState()` | Clear all state |

#### Builder Lifecycle States

```
spawning → implementing → blocked → implementing → pr → complete
               ↑______________|
```

| Status | Meaning |
|--------|---------|
| `spawning` | Worktree created, builder starting |
| `implementing` | Actively working on spec |
| `blocked` | Needs architect help |
| `pr` | Implementation complete, awaiting review |
| `complete` | Merged, ready for cleanup |

### Agent State (Spec 1595)

Each agent (builder or architect) is served one attention state on the overview: `working`, `needs-input`, `idle`, `blocked` or `dead`, as `agentState` on `OverviewBuilder` and `ArchitectState` (optional and nullable; `null` means "nothing known", and today's PTY-silence rule applies). The pipeline, in order:

- **Contract** (`packages/types/src/agent-state.ts`): `AgentState`, `AgentActivity`, `NeedsInputDetail`, `ServedAgentState`, `AgentLaunchIdentity`, `AgentLifecycleEvent` with five harness-neutral event names (`session-started`, `turn-started`, `tool-activity`, `needs-input`, `turn-ended`). Shapes only; no policy ships in types.
- **Reporter** (`agent-farm/utils/lifecycle-reporter.ts`): a generated, dependency-free CJS script plus a `--settings` hooks file, installed under `AGENT_FARM_DIR/hooks/` (0700/0600, temp+rename, only on change, no secret). It is Claude's only, behind the optional `HarnessProvider.buildLifecycleReporterInjection` capability; Codex, OpenCode and custom harnesses get none, and their agents are served from liveness and porch only. Every launch path (spawn, `--resume`, `workspace recover`, architects) goes through `resolveLifecycleReporterInjection`, which installs first and injects nothing if the install fails, because Claude refuses to start with a missing `--settings` file. The script maps Claude hooks to neutral events: the question tool's kind comes from the tool name; the summary is the tool's primary argument, single line, control characters stripped, at most 200 characters. Identity is copied from the launch env (`CODEV_BUILDER_WORKTREE`, or `CODEV_ARCHITECT_WORKSPACE` plus `CODEV_ARCHITECT_NAME`) and the port from `CODEV_TOWER_PORT`. Since Issue #2274 each Tower launch also hands Claude a settings file of the agent's own (`hooks/agents/<16 hex>.json`: the same hooks plus `env` naming that agent and Tower's port, the other identity variables empty; no secret), because a conversation Claude Code moves into its background daemon runs under the daemon's environment, not the agent's, and the `--settings` argument is what travels with it. Claude Code applies that `env` to the whole session, so every agent's shell now carries the other identity variables set empty: a reader must treat an empty identity variable as unset (all readers test truthiness), never test for its presence. Tower deletes at start only the files of agents positively gone (worktree or workspace missing, or rows read cleanly without the name); never the Machine Manager's, never on a failed read. Each hook POSTs once to `127.0.0.1` with a sub-second deadline and no retry, then exits 0 with no output. Hooks are `async`, so a stopped or hanging Tower never delays a turn and never prints into the TUI. The hook command is a fail-silent shell wrapper, so a missing script is silent too. The hooks concatenate with the worktree write-guard's hooks; they never replace them.
- **Ingestion** (`servers/agent-state/route.ts`, `identity.ts`): `POST /api/agent-lifecycle`, local-key auth, 8 KB cap, strict validation, empty 2xx. Paths are normalized with `normalizeWorkspacePath` before the registry lookup. The agent is resolved to Tower's canonical id the way `afx whoami` resolves it, and an unknown agent is rejected. A report whose record (the hook's `transcript_path`, sent on every event) is positively another agent's is refused `409 FOREIGN_SESSION` and changes nothing (`agent-state/foreign-session.ts`): the record exists in another project's folder under Claude's projects folder and a resume from the agent's folder does not find that session, or (architects) a sibling's row names the session or one it derives from (one step; longer lineage is #2275's). Machine Manager reports are not judged. A record not found is applied. Every unapplied report logs one line: code, agent, terminal, never content. An applied report naming another session also stores it as the agent's launch session (row or `.builder-session-id`, `conversation/session-follow.ts`) once the agent's own resume can open it.
- **Store** (`servers/agent-state/store.ts`): **memory only**, by owner ruling. Nothing is written to `global.db`, so after a Tower restart every agent starts with no reported state. Ordering (SC17): an older hook time is ignored, a different session supersedes only with a newer hook time, and a hook time far in the future is rejected; the ordering watermark (`latestHookAt`) advances on every accepted report, even one that changes nothing served. A turn that ended is over (Issue #2336, over Spec 1595's SC5): a `turn-ended` with `backgroundWork: true` makes the agent `idle` with `backgroundWork` held beside it, a detail surfaces word ("background task running") and never a state. A new turn or session, or a turn end that says there is none, clears it. Claude's `Notification(idle_prompt)`, 60 s after `Stop` even while the task runs, and a background subagent's tool calls (`tool-activity` with `subagent: true`, from the hook's `agent_id`) do not: neither starts a turn. Changes reach clients as `overview-changed`, coalesced per workspace on two lanes (`broadcast.ts`, #2036): a state change (activity, background work, needs-input detail, liveness) over a 500 ms window, and a change that moves only the report time (`activityAt`, about one per tool call while `working`) at most once per `AGENT_STATE_TIMESTAMP_BROADCAST_MS` (30 s). A state change cancels the pending timestamp notification. So a client's `activityAt` is at most about 30.5 s behind Tower's.
- **Liveness** (`servers/agent-state/liveness.ts`): the one place `dead` comes from. One `ps` census every 5 s walks shellper → launch loop → agent for builders, and shellper → agent for architects. An agent is not alive with no session, an exited session, a restart wait, or a loop with no agent child; `dead` is published after two consecutive misses. A failed census publishes `alive: null`, never `dead`. Detached daemons a harness leaves behind (Codex's `app-server`, parent pid 1) are not loop children and are ignored.
- **Projection** (`packages/core/src/agent-state.ts` `projectAgentState`, called per request by `serve.ts`): blocked (the overview's own `detectBlocked`), then dead (never for `complete`/`verified`), then reported activity, then `null`.
- **Predicate** (`packages/sdk/src/builder-helpers.ts`): `agentAttentionState`, `isIdleWaiting` and `deriveAttention` are the only consumers of the served state; every surface (extension status bar, badge, Builders and Tower views, panel, dashboard card and Needs Attention) goes through them. `needs-input`, `idle` and `dead` count as waiting at once. A served `working` stops suppressing the count after today's 5-minute PTY silence (this covers Esc interrupts, which fire no hook). `working` with `backgroundWork`, which only a Tower before #2336 serves, reads as `idle`. Idle architects are not counted.

Known limitations:
- Claude fires no hook when a person answers a prompt, so its report stands until the next one. Tower ends the reported ask itself once the screen shows the input box back (see Stuck terminals); where it cannot read the box with confidence, the agent is served `needs-input` until its next report (#1851).
- An agent at a pre-session dialog (folder trust, external imports) reports nothing until the dialog closes, so it is served `null`.
- If `~/.agent-farm/hooks` is deleted by hand, Claude fails with "Settings file not found" (exit 1), and baked builder loops relaunch every 2 s until the next `afx spawn --resume` or `afx workspace recover` reinstalls the files. Any Tower launch or `afx spawn --resume` recovers.

**Stuck terminals (Spec 2294).** `servers/stuck.ts` is the one judgment of whether a terminal cannot go on without a person. Three readers share it, so they cannot disagree: the served state (`live-agents.ts`), the Stuck items (`stuck-terminals.ts`) and the owner notice's rule and words (`held-words.ts`). A new cause goes there, never into a reader.
- **Two steps.** `judgeState` reads the report and the screen and gives the served state with its cause: in the order that names an agent with several, `screen` (one Tower recognises, `recognised-screen.ts`), `asks` (a reported permission or question; kind `other` is no cause) or `no-input-box` (the mail drainer's finding, #2214; a prompt hides the box too, and an ask that says what it asks names it first, by `saysWhatItAsks` in `recognised-screen.ts`, the one rule the served state uses too). `stuckRecord` adds `messages-held` (mail past the reporting time, on a hold worded as stuck) and words the `StuckTerminal` (`packages/types/src/stuck.ts`). An exited agent, a finished builder and the Machine Manager's merely held mail make none. `no-input-box` follows the render gate's reading, which since #2310 takes a command echoed above its panel (`/config`) for no input box, as it does a panel with none (`/rewind`).
- **On read, nothing stored.** No timer, process or table: each read judges the running workspaces' live terminals, with one query of the mailbox for all of them. The only memory is how long a session has shown its screen (a `WeakMap` on the session, so a redraw does not restart the age) and, with an agent's report, the readings that show its ask to be past.
- **An answered ask.** While the latest report is an ask, the judgment tells the store what the settled reading of Claude Code's box finds (`readBoxBack`, `store.inputBoxRead`). Two readings at least a second apart with the box back, from five seconds after the report, serve the agent `working` or `idle`; one without it brings the ask back. The report is left as it is.
- **Where it is read.** `GET /api/decisions` (`document.stuck`), the overview (`stuck`, a count), `GET /api/machine/decisions` (each workspace's `stuck`, and `machineManagerStuck`). Another Tower's reads carry none of it. Ids begin `stuck.` (`isStuckId`), which the lint refuses in a decisions file.

### The Conversation View (Spec 2136)

A dashboard pane can show a Claude Code or Codex agent's session as a conversation (prompts, replies, tool calls, and for Claude Code a live card for the reply being written) instead of its terminal. One owner setting turns it on for the whole Tower; then each Claude Code or Codex architect or builder tab has a "Conversation view" / "Terminal" switch, remembered per device. A shell, or an agent on another harness, has no switch. Off is the default, and while it is off Tower does no view work at all (`counters.ts` stays at zero).

- **Setting** (`servers/conversation/setting.ts`): `global.db` table `owner_settings`, key `conversation-view`, value `on` or `off` (no row is off). Read once and kept in memory. A write broadcasts `conversation-view-setting` on `/api/events`; every open stream ends with `hello { supported: false, reason: 'setting-off' }` when it is turned off.
- **Which agent, which record** (`agents.ts`, `session-record.ts`, `record-location.ts`): the terminal's agent and harness (by the mailbox's identification: the running command, then the launch script, then the configured harness), its session (the agent-state store's, else the launch session: the architect's row or the builder's `.builder-session-id`), followed to the end of its chain of derived records (below), and its record. The record is the lifecycle reporter's `transcript_path` when it is a regular `<session id>.jsonl` directly inside a directory directly inside `<Claude home>/projects` after every link is resolved, else where resume looks, under the same check. Tower never writes there.
- **Lineage** (`utils/session-lineage.ts`, Issue #2275 in #2274): Claude Code starts a record derived from another (a fork, as its background daemon's move of a conversation; a compaction written to a new record) with a `derived-from` line naming its source, in the record's head. From a session, the chain goes to a record in the agent's own project folders that names it there and in which something was last said no earlier (a fork its source outlived is not where the conversation went). Issue #2314: that is the time of the last user or assistant entry a person or the model wrote, never the file's, which Claude Code's own lines move: the ones it writes when its terminal is stopped, and those a resume adds before anyone speaks, a `<synthetic>` assistant entry among them. File times only narrow which records are read. A record named `via: subprocess` (a `claude -p` the agent ran) is not followed; a record that also names another record derived from the same source descends from that one, since a fork copies history; at a fork (two children) it stops at the record before it; an architect's chain never enters a session a sibling's row names. The view shows the chain's end (the Machine Manager is not followed), with no activity when the store's session is another one. An architect's workspace start, sibling respawn and crash relaunch resume the end: as it is when no process holds it, else as a copy under a new id (`HarnessProvider.session.forkResumeArgs`, Claude's `--resume <end> --fork-session --session-id <new>`), when held outside every agent or when Codev cannot tell (Windows' synchronous read, a failed census), since resuming a held session collides; an end another agent's process holds is not followed. The row takes the session launched, and the holder is left alive and untouched, said in words in the start's notices and Tower's log. The restart bake follows no chain (it records nothing). A start, respawn or crash relaunch that resumes a record although something was said later in one derived from it (a fork, another agent's holder, a sibling's row), or that could not read whether there is one, says so in a WARNING, in Tower's log and, for a start or respawn, the launch notice (`olderResumeWarning`, issue #2314). A builder's resume is unchanged.
- **Where a holder stands** (`placeSessionHolders`, `architect-session-holder.ts`, Issue #2274): #1224's rule (a session a foreign process holds means a fresh conversation) is narrowed for architects. A holder is placed by its chain of parent processes against Tower's agents (each architect, builder and Machine Manager terminal in `terminal_sessions`, and any shellper whose config names an architect or the Machine Manager). **Outside** every agent (Claude Code's daemon, a claude started by hand or in a plain shell terminal): the architect's own session is resumed as a copy, as above, since a copy collides with nothing and keeps the conversation. **An agent's** own process: fresh, as before, since a copy would hand one agent another's history. **Not placeable** (a parent gone between reads; on Windows no creation time, where a parent created after its child or not listed ends the chain; the table unreadable): each path as before (fresh at a start or respawn, a plain resume in the crash relaunch). The crash relaunch leaves the architect's own live terminal out of its reading. The Machine Manager's and builders' resumes are unchanged.
- **Reading** (`record-reader.ts`): one reader per record, shared. A window is the latest 300 items and a byte budget, read backward; `follow` catches up from a cursor and joins the tail in one step. A cursor names the session, the file's identity and a line-boundary offset; a stale one gets a `reset` and a new window. A record that shrinks or is replaced resets every follower. Reading a line costs its own length either way (its pieces are joined once), and a line past `RECORD_LINE_MAX_BYTES` (8 MiB) is stepped over unread: a "too large" item with Open terminal stands in its place.
- **What leaves Tower** (`allowlist.ts`): an allowlist that builds each entry afresh from named fields, never a filter. `<system-reminder>` spans are stripped (unbalanced tags withhold the whole text); tool inputs and results are cut by UTF-8 bytes, each cut marked. A shape Tower relies on and does not find is a **misfit**: the page hands the person the terminal with a banner, and Tower logs `conversation: Claude Code <version> wrote an entry the view does not fit: <reason>` once per version and reason. Nothing logged carries record text.
- **Stream** (`stream.ts`): `hello` (the agent, its Claude Code version, and whether the release contract check passed that version: `claude-contract-versions.ts`), `session`, the window as `entries`, then new entries, `state` on every activity change, `live`/`live-end`, `reset`, `misfit`, and `ping` every 15 s. Streams are capped apart from `/api/events`.
- **Live card** (`live/`): while a reply streams into the terminal and the record holds nothing of it yet, Tower reads the reply off the screen (`live/contract.ts` holds every fact it relies on in Claude Code's screen) and sends it as `live`. The recorded reply replaces it (`live-end`); a turn that ends with nothing recorded ends it `not-recorded` after 5 s, and the page keeps it, frozen, after the newest entry recorded by the turn's end (a prompt typed in those 5 s comes after it). Only a page's stream reads the record for the swap, so when those 5 s run out with no page open Tower decides nothing: the card waits, undecided, and the next stream's first entries settle it, frozen if they reach back to it with no reply, else gone unsaid (a window that starts after it, or no record). No card starts with no page open, so what waits is at most the cards open when the last page left. A card that only ever showed the fallback held no reply (its turn's last work was tools, or it was interrupted before any text): the page drops it, and Tower does not keep it for streams that join. When a reading does not continue the held rows, the card stops growing and says the whole reply appears when complete. A page keeps a card until Tower ends it, so Tower never drops one unsaid (issue #2340): a same-session `SessionStart` (a compaction, `/compact`) ends the turn as a turn end does, a new session ends every card, and a new turn's first card ends the last turn's fallback, so one card is being written at a time. A tool call's line is told from a reply by how it is drawn, not by its letters: the tool's name is bold and runs straight into `(` (`contract.ts` `isLabel`); a bold row standing alone (`Stop Task`, or a heading) is held back until more is drawn under it. Read as a reply, such a line left one card open per call. The page's guard behind that drops any card still open when a newer one begins, and any still open 15 s after the agent went idle, each with a console warning, so it never hides a fault in Tower. A reply block whose record is slower than the next block's card goes the same way, and is back as its entry, with "Reply complete", when the record comes. `CODEV_CONVERSATION_LIVE_EXTRACTION=off` in Tower's environment forces the fallback card (status only).
- **Page** (`apps/web/src/conversation/`): the view (`ConversationView` and what only it imports) is a lazy chunk, fetched the first time a pane shows a conversation; the setting client, the per-tab mode store, the misfit banner and the switch load with the dashboard. The switch is one icon button per Claude Code tab (`ConversationControl`), in the agent pane at the same spot in both views, outside the terminal's controls and the view's header (Issue #2226). **A tab shows its terminal until the person flips that tab**: a tab with no stored choice is `terminal`, the first flip turns the setting on if it is off, and turning it off (the icon's long-press or right-click panel, the only place it is offered) returns every flipped tab to its terminal, so turning it on again changes no other tab. Per-device choices (the per-tab switch, "Also show": tool calls, thinking, messages between agents and compaction notes, each hidden by default and a hidden run drawn as one "N steps hidden" line, Issue #2258; fold) are in local storage under `codev.conversationView.v1.`. "Open terminal" switches the tab to its terminal for anything the view cannot do.
- **The Claude Code contract**: the reader and the live card rely on undocumented record and screen shapes. `pnpm claude-contract-check` (packages/codev) runs a scripted session on a scratch Tower and asserts them; the RELEASE protocol runs it before every release, and a version that passes is added to `claude-contract-versions.ts`. The page shows "Not yet checked against Claude Code <version>" for any other.

**Typing and Stop (Spec 2141).** The view has a box at its foot: a line typed there goes into Claude Code's own input box as the person's typing, and Stop presses Esc. Send and Stop keep fixed places (D1); the clear actions sit behind the view's one options button, and terminal tabs carry nothing new (D2); a sent line is drawn as the person's prompt from the moment it is sent (D3).

- **Wire** (`conversation-input.ts` in codev-types): control frames on the terminal's own WebSocket, never a second connection, and never a size. The page says `line-hello` on every (re)connect and Tower answers `input-ready` at once (an older Tower says nothing, and the page then sends nothing). A `line {id, text}` gets exactly one `line-result {id, status}`, in order, one pending per connection; a `key {id, key}` (`escape`, `enter`, `clear-composer`) gets a `key-result`, and a Stop that was written a second one within `STOP_WATCH_MS` when Claude Code's box comes to hold text (`composerBusy`, `handedBack`). A refusal says why (`busy`, `composer-busy`, `not-ready`, …; for a key, `no-box`, `not-working`, `box-holds-text`, `box-empty`, `not-the-line`, `caret-not-at-end`).
- **Who takes them** (`servers/conversation/input/line-channel.ts`): only a terminal whose agent's harness takes input, by its harness definition's input profile (detail 6; Spec 2414: Claude Code and Codex); a shell, an agent of another harness or an unknown agent answers `rejected` and nothing is written. So is a line that is nothing but white space once control characters are removed (`cleanLine`), and `shift-tab` (step 3's). Tower logs each line's id, length, status and time, and each key's, never a line's text.
- **The settled reading** (`composer.ts`, detail 8): every line and key is decided on one reading of the program's box. The mirror must be parsed and input quiet for 300 ms; the program's profile governs cursor visibility, resize settling, how to recognize the box and its working indicators, and which screens can only refuse. For Claude Code, a command echoed above an open panel is no box (Issue #2290): the view defers to the render gate's `isTypedText` (Issue #2310; see [7. Message Delivery](#7-message-delivery-afx-send--inbox-first-spec-1313)).
- **A line** (`deliver-line.ts`): under the per-terminal submit lock as a `'line'` holder, only on an EMPTY box, the look and the first byte in one synchronous step, so it never merges with text in the box or answers a dialog. Typed in 100-byte pieces 15 ms apart, each new line as LF, because Claude Code records a long paste inside `<pasted_content>` (detail 11, measured on 2.1.345); a line with a tab or over `LINE_TYPED_MAX_BYTES` (4,700) is one bracketed paste, and the box says it reaches Claude Code as pasted text. A last word starting with `@` gets one space, so the file picker has closed when Enter arrives. Bounded: 1 s for the lock, 1 s to look, under 0.8 s to write. Every byte is the terminal's input, so the mailbox's gate and the 300 ms settle see it as typing. The mailbox is not involved: a line is not a message.
- **Keys** (`keys.ts`): each an `'operator'` hold of the same lock (as `afx interrupt`'s Esc), decided on the reading in the same step as the first key. Stop writes Esc only while the screen shows the program working, never idle or on a screen only a person can answer. Codex can show it is working while holding text; Claude Code refuses Stop with text in the box. Press Enter requires this connection's last line or its paste placeholder. Clear it uses the program's keys: Claude Code writes Ctrl+U then Backspace and Ctrl+U for each further row; Codex requires the caret on the last row and first moves to that row's end with Ctrl+E.
- **One draft** (`draft.ts`, Issue #2260): the draft lives where the person is. A `draft {id, op: take | put | claim, text, put?, discard?, token?}` frame gets one `draft-result {id, status, text?}`, one take or put pending per connection, and only to a page whose `input-ready` said `drafts: true`. Same lock (a `'line'` hold, no inbox row) and same settled reading as a line, decision and first byte in one step. **take** (entering the view): Claude Code's box is emptied with Clear it's keys only when it holds what the view may hold: the view's own text, the draft it put there, the text the person chose to drop, or, the view empty, a draft read whole. "Whole" means one row, nothing dim, no placeholder: Claude Code word-wraps its box, so a wrap and a new line look alike. `taken` only once a settled reading shows the box empty, else `not-cleared`. **put** (flipping to the terminal): the view's draft is typed as a line is, with no Enter, into an EMPTY box only. A placeholder never counts as the view's text, because it does not say which paste it stands for. "Holds" is exact (`holdsDraft`): only white space the screen does not show (at a row break, at the end) is unseen. A line sent while the box holds exactly that line is written as Enter alone. While a Stop's watch for its hand-back runs, a draft is answered `busy`. **claim**: a take that emptied the box is kept by its `token` in Tower's memory only (never logged or stored) for 30 minutes; a page whose answer was lost claims it back once connected, once, never touching the box. The page takes only on the person's own act on it (shown, visible again, focus in the box): a connection coming back by itself takes nothing.
- **Stop's end** (`agent-state/interrupt-watch.ts`, R7.5, #2128): Claude Code fires no hook on an interrupt, so Tower reads the turn's end off its screen mirror after an Esc it knows of (the page's Stop, `afx interrupt`, a lone Esc from any terminal connection, or the interrupt marker in the record): the interrupt row under the turn's prompt, or the prompt back in the box, on settled readings. Then the served state leaves `working` at once, for every reader.
- **Page** (`apps/web/src/conversation/input/`): `InputBox`, `lineChannel.ts` (the frames, a line's progress, reconnects: nothing is re-sent on reconnect until a fresh Enter), `StopButton`, `SentLine`, `notices.ts` (every refusal's words and its Open terminal / Clear it). History and the draft are kept on the device (`history.ts`, under `codev.conversationInput.v1:`), with lines that look like secrets never kept (`neverKept.ts`). The draft is saved at each change typed, this tab's record alone, because Firefox drops storage work done late in `pagehide` on a reload (Issue #2256). `drafts.ts` says what each draft answer does to the box and its notice. A bare menu command (`CLAUDE_MENU_COMMANDS`, `/model` and the like) is not sent: it would open a menu the view cannot answer. The list goes stale as Claude Code adds commands: one it does not name is sent, its panel opens in the terminal, and from then on every line and key is refused with "Claude Code is showing something in the terminal" and Open terminal.
- **The contract** for this step is in the same check: lines and keys sent through the page's own frames to a real Claude Code, recorded as detail 11 says, Stop during text and before output, the hand-back, the placeholder, and the menu commands (never `/model`, `/login` or `/logout`). A menu is closed as its footer says: 2.1.346's `/config` takes two Escs, the first only leaving its search field.

**Images in a line (Spec 2337).** The box takes images by paste, drop and an attach button (the device's own picker), each uploaded at once through the terminal view's `paste-image` route, and sends their paths with the line. Measured on Claude Code 2.1.347: a path pasted alone becomes `[Image #N]`, the file is read at the paste, and paths, then text, then Enter make one prompt with the images in the order pasted; a path to no file or to a non-image stays as text, so the placeholder is the only proof of an attach.

- **The uploads** (`servers/paste-images.ts`): only what `ATTACHMENT_TYPES` (codev-types) lists, by Tower's own check (`uploadExtension`): PNG, JPEG, GIF, WebP and PDF by their bytes, and text (UTF-8, no NUL) only under a `?name=` with a TXT, Markdown, CSV, JSON or log extension (Issue #2460). An image is kept as `paste-<uuid>.<ext>`, a document as `paste-<uuid>-<its name made safe>.<ext>` (`uploadStem`); kept in `<AGENT_FARM_DIR>/paste-images`, 0700 and 0600 on macOS and Linux, a link or another account's folder refused with nothing written (no fallback folder); never served; files named as the route names them swept a day after their own upload, at Tower's start and hourly. The old `<tmp>/codev-paste` is left alone.
- **Wire**: `line {id, text, attachments}` with at most `LINE_IMAGES_MAX` (4) paths; `text` may be empty. `input-ready` says `images: true` on a terminal whose agent takes input (Claude Code's, Codex's), and the page's attach button works only then. New statuses `image-missing` (with `missing`, the positions gone), `image-not-attached` and `cancelled`; a `key-result` may carry `cancelled: true`.
- **Tower** (`line-channel.ts`, `deliver-line.ts`): every attachment must be one of the route's own files (`ownPasteImage`: directly in the folder after links are resolved, the route's name, a regular file within the limit whose bytes match its extension), else `rejected`; none on a command. In the line's one hold, on an empty box: each path as one bracketed paste, then `waitForPlaceholders` (`composer.ts`) until a settled box holds exactly the line's placeholders so far, counted with white space removed because Claude Code wraps `[Image` and `#3]` over two rows; then the text, then Enter. No placeholder within `IMAGE_ATTACH_WAIT_MS` (5 s) of a paste: `image-not-attached`, no text, no Enter, and the page offers Clear it. The page waits `lineAnswerWaitMs(n)`, 10 s plus 5 s per image.
- **Documents** (Issue #2460): Claude Code makes no placeholder for a pasted path that is not an image, so a line's documents (`uploadKind`) are not pasted: Tower writes them after the text, each on a line of its own as `Attached: <path>` (`withAttached`, codev-types), typed with the text in the same hold; the leading word keeps a line of documents alone from starting with `/`. The page compares the record with that same text (`pending.ts`), and `items.ts` lifts those trailing lines (`splitAttached`, only paths named as the route's) out of a recorded prompt, which draws each document by name, and size from the page's copy, never the path.
- **Stop while attaching** (R4.8): a Stop from the connection whose line with images has not had its Enter written takes no lock and writes no Esc; the line writes nothing more, empties what it wrote with Clear it's keys (`clear-box.ts`), and answers `cancelled` once the box is seen empty (`dropped` otherwise). Once Enter is written, and from any other page, a Stop is an ordinary Stop.
- **Page** (`attachments.ts`, `AttachmentStrip.tsx`): thumbnails from the page's own object URLs, never fetched back; a URL belongs to whoever draws the image (the box until Send, then the view). Images are never kept on the device: not in the history, not in the saved draft. Press Enter, the hand-back and `pending`'s match take off exactly as many leading placeholders as the line has images; any other `[Image #N]` is text. A recorded prompt the page did not send, or one after a reload, draws a numbered note per image.
- **The contract**: `input-line-image` in `pnpm claude-contract-check`; `pnpm claude-image-session` sends images from the real page to a real Claude Code on a scratch Tower (run only on the architect's word). Both stop with no key at a usage, account, sign-in or update notice (`scripts/lib/screen-notices.mts`).

**The Machine Manager's conversation (Spec 2245).** The Machine Manager's pane on the landing page renders its terminal through `AgentPane` (tab id `machine-manager`), so a Machine Manager on Claude Code gets the same control, view and box as an agent tab. It is in machine scope, so every server piece is its own case, never a workspace with a stand-in path:

- **Reports**: `AgentLaunchIdentity` gains `{ kind: 'machine-manager' }` (no other key); the reporter names it when `CODEV_MACHINE_MANAGER` is exactly `1` and neither workspace identity is set. Every Machine Manager launch (`withRole`'s two returns and `resumeLaunch` in `machine-manager.ts`) appends the reporter. `POST /api/agent-lifecycle` branches on the kind before `resolveAgentIdentity` (which takes `WorkspaceLaunchIdentity` only) and applies it to **a separate `AgentStateStore` instance** (`agent-state/machine-scope.ts`, keyed by the fixed internal `MACHINE_SCOPE_KEY`, never a path). No workspace reader (overview, attention broadcast, liveness sweep, `/api/machine/agents`) is handed that instance.
- **Runs**: the holder's `beginRun(at)` / `endRun()` empty the store and raise one change on it. A run begins **before `createSession`** (a fast first hook can fire during the replay wait), at a reconnect, and on a relaunch of the live session's harness. It ends on stop, rollback and shutdown. A report whose hook time is before the run's start is ignored (`previous-run`), and one with no run is 404 `UNKNOWN_AGENT`.
- **Conversation**: `conversation/machine-agent.ts`'s `MachineManagerAgentLookup` finds the live Machine Manager's terminal and nothing else. `conversation/tower.ts` makes a second set of streams, entries handler, live cards and interrupt watch over it and the machine store, sharing only the record readers, counters, setting and Claude home. The root pair `GET /api/conversation/:id/stream|entries` serves only it. A workspace's pair never finds it.
- **Lines and Stop**: a terminal connection's scope is the route it came by, passed by `setupUpgradeHandler` (root `/ws/terminal/:id` = machine, `/workspace/…/ws/terminal/:id` = workspace, workspace when none is passed). By the root route only the live Machine Manager takes lines and keys, and by a workspace route never. `interruptWritten` routes by terminal: the live Machine Manager's arms the machine watch.
- **Page**: the pane bundle carries its own `ConversationSettingStore`, read once at mount. `tower.html`'s `handleTowerEvent` hands it the `conversation-view-setting` broadcast (no toast, no notification) and `{ type: 'connected' }` with `afterGap` through `codevMachineManagerPane.towerEvent`. `pane.css` sets the thirteen `--conversation-*` properties the view reads, which only the dashboard's `index.css` set before. `paneBundle.test.ts` fails if a property is read without a fallback and never set. With machine shells (Spec 2225) the Machine Manager's line is `MachinePane`'s Machine Manager tab: unmounted while a shell is chosen, it comes back on the view this device left it on, and a shell's tab is a plain terminal with no control.

**Codex agents (Spec 2410).** What differs between harnesses is one definition each; the streams, the entries route, the record reader and the session lookup are shared and take a definition per agent.

- **The seam** (`servers/conversation/harnesses/`): `HarnessDefinition` (`types.ts`) holds a harness's home, the agent kinds it serves, whether its launch session counts, which of Claude Code's own machinery applies (derived records, the interrupt watch, reported asks for `afx interrupt`, the session follow) and whether Tower remembers its record; and its functions: accept a reported record path, read the record's head, pass one line through its allowlist, its version and whether its format check passed it. `HarnessRegistry` (`index.ts`) finds an agent's by harness and kind; none means the view refuses it with `not-claude-code`, a reason that keeps its name on the wire. What the page may do per harness (`input`, where asks are answered, `live`) is the types package's `CONVERSATION_HARNESSES` (`harnesses.ts`), read by Tower and the page alike. Claude Code's definition (`claude.ts`) wraps the code above unchanged; a golden test of its frames (`fixtures/golden/claude-frames.txt`) holds it so.
- **Codex's definition** (`harnesses/codex/`): no launch session and no looking by directory (two Codex agents in one folder could not be told apart): an agent's session and record are the ones its latest report names. `location.ts` accepts a reported path only as a regular `rollout-<…>-<session>.jsonl` (or `_<id>.jsonl`, a new file after an edit of an earlier message) directly inside `<Codex home>/sessions/YYYY/MM/DD/`, links resolved; archived and compressed records are refused. `head.ts` reads the first line, `session_meta`: its id must be the session's, its `history_mode` (`legacy`, `paginated`, absent meaning legacy) says how every line is read, its `cli_version` is the version shown. `allowlist.ts` builds entries from named fields of `event_msg` and `response_item` lines (legacy) or `item_completed` items (paginated), as tool steps named `codex.*`; no `response_item` message of any role passes, nor reasoning text, the working directory, instructions, `AGENTS.md` text or a compaction's summary. Unknown kinds are dropped and counted; a line that lacks a required field, or a head that does not fit, is a misfit.
- **Codex's reporter** (`utils/codex-lifecycle-reporter.ts`): a second hook script beside Claude Code's, same route and rules (Spec 1595), reporting `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PermissionRequest` (needs-input of kind permission), `Stop` and `Interrupt` (not `PreToolUse`: Codex runs it at the same moment as the ask it comes with, and the async reports arrive in either order, so its tool activity could end that ask; R13) with `session_id` and `transcript_path`. Codex is given it per launch, never by a file: one `-c hooks.<Event>=…` per event, byte-identical for every agent, and `--no-daemon`, so the hooks run in the agent's own process with its launch identity. Only when `codex features list` and `codex --help` (probed once per process, 5 s each, `utils/codex-probe.ts`) show Codex takes them, and only when Codev's trust mark (`codex-trust-mark.json` in the hooks folder, written by the reporter itself from `SessionStart` and `SessionEnd`) names these declarations' hash for this Codex home; otherwise the launch is exactly as before. `afx codex-view` is how the person sets the mark up, once, by trusting the hooks in Codex's own screen; `--off` removes it. `utils/reporter-injection.ts` adds the arguments on every launch path: an architect's start and restart, a builder's launch script and its relaunch loop. As for Claude Code, the reporter runs whether the setting is on or off; a Codex agent's reported asks do not count for `afx interrupt`, and the interrupt watch and the session follow do not act on it.
- **Across a Tower restart**: the store is memory only, so Tower keeps a Codex agent's last session id and record path in `conversation_record`, bound to its terminal's process (`remembered-record.ts`; see Pattern under Key Design Decisions).
- **Page**: a Codex tab gets the same one control and the same view, with the box (Spec 2414; until then a line, "Codex takes typing in its terminal.", stood in its place). No live card. While the reported state is needs-input, the waiting card says "Codex is asking in the terminal", with the tool, the summary and Open terminal, the way to the approval, which is answered only in the terminal. Before a record is found the start-up card says which of three cases it is (`session.reporter`: `launched`, `not-set-up`, `set-up-since`; `CODEX_STARTUP_TEXTS` in `apps/web/src/conversation/program.ts`), with its Open terminal. Codex's tool steps are drawn by `tools/Codex.tsx`.
- **Typing to Codex (Spec 2414)**: Spec 2141's one line path, with what differs held per harness in an input profile (`input/profiles.ts`, `HarnessDefinition.input`, present exactly when the types table says `input: true`), never in `isClaudeCode` branches. Codex's: its box read by the render gate's `CODEX_PROFILE`, the box counted only with the rule drawn under it; working is "esc to interrupt" in the footer or in the `• Working (…)` row as the nearest row above the box; no reading is an ask (Esc on Codex's approval answers it "No"), so Stop is refused there; Codex shows that sign with text in its box too, so a box holding text with no sign is idle and Stop is refused `not-working` (Claude Code's `box-holds-text` says its screen cannot tell; `InputProfile.workingShownWithText`); every line and draft is one bracketed paste and Enter 80 ms later (Codex takes typed text and Enter as a new line, #2427), drawn past 1,000 characters as `[Pasted Content N chars]`; Clear it leads with Ctrl+E (an unknown `/name` leaves the cursor at the text's start) and refuses a cursor above the box's last row (`caret-not-at-end`); after a resize no reading counts until Codex draws a frame, or with input written meanwhile until 3 s have passed (`PtySession.lastResizeAt`, `SessionScreen.drawnSinceResize`). The interrupt watch and the box hand-back do not run for Codex. On the page the box's words name the tab's program, and its own rules are the program's (`ProgramWords`: the pasted note, which draft stays in the page, how a sent line is matched, the menu commands): a Codex `/` line goes as written, with Claude Code's `CLAUDE_MENU_COMMANDS` never applied to it; a panel it opens in the terminal refuses the next line as `not-ready`, with Open terminal, and an unknown one left in Codex's box refuses it as `composer-busy`, with Clear it. Sent lines are matched by their text alone (Codex never records a paste's placeholder), and a draft over 1,000 characters stays in the page. A line stopped before Codex recorded its prompt (Codex records it 0.2–0.55 s into the turn, and puts nothing back into its box) comes back from the page's own copy, with its images, into the box of the page that sent it (`stoppedLines` in `input/pending.ts`, for a program whose words say `returnsStopped`): only a line written whole while the agent was idle, not a `/` line, alone on its anchor unshown, a turn start served since its send (kept when it comes, since the served one goes null at idle) and the agent idle now, and the first prompt, reply or interrupt after its anchor an interrupt recorded at or after that turn start; once. A Stop from the terminal counts the same, since only the record and the served state are read.
- **Codex's format** is undocumented and changes over time. The runtime fit check is the misfit above. Codex's format check (`harnesses/codex/format-check.ts`, run by `node scripts/codex-format-check.mjs` on a built package) checks a real session's records, and the reports Tower logs under `CODEV_DEBUG` (`Lifecycle report received: <json>`: agent, session, event, time, record path, an ask's kind; never its text), against every item the view relies on, and says pass, fail or not checked for each. It never runs Codex: `codex features list` and `codex --help` are given as files. A version that passes the real-session check (R13) is added to `harnesses/codex/contract-versions.ts`; the view's menu says "Not yet checked against Codex <version>" for any other, and works on any version that fits.

**Event streams and buffering** (both of Tower's event streams, `/api/events` and the conversation stream): their head is one shared `EVENT_STREAM_HEADERS` (`servers/event-stream-headers.ts`): `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` ask a proxy between Tower and the browser neither to compress nor to hold the stream. WebKit (Playwright's WebKit 26.4 on macOS, and probably Safari) holds the newest bytes of a fetched stream until more arrive: a `live-end` written right behind its entry reached the page only with the next 15 s ping. The conversation stream therefore writes every frame of one tick as one corked write (Node joins them into one HTTP chunk), then sends an SSE comment `:` 50 ms after the last frame (`CONVERSATION_NUDGE_MS`) to release what WebKit holds. Every frame restarts that wait: a comment written right behind a frame can be held with it, and frees nothing. Node 26 sends a corked response's last chunk before the corked data, so `end()` uncorks fully first. `/api/events` has the headers but not the cork and nudge; its WebKit behaviour is untested. A new event stream should take both. Codev Cloud's relay to the browser is outside this repository; a trial through it (2026-12-10, review 2136) found nothing held.

Known limitations:
- A turn end never reported (Claude Code's `Stop` and its 60 s `idle_prompt` both lost) leaves the served turn under way, so the next prompt is taken as a line typed into it: the state line keeps counting from the old turn's start (`turnBeganAt`), as the live tracker keeps its turn (`Turn.reported`). Both agree; neither restarts. `turnStartedAt`, which the interrupt watch reads, follows every `turn-started` (issue #2340).
- A compaction (a same-session `SessionStart`) ends the turn as a turn's start does: a card takes only a reply recorded before it. A reply in flight whose entry is written after the compaction's hook time is said "not recorded" though it was (issue #2340: before, the card was dropped with nothing sent).
- After Esc, which fires no hook, a new prompt is taken as part of the same turn until the interrupt's entry is read (the interrupt watch, above, now ends the served turn from the screen; the live tracker still waits for the entry).

### Worktree Management

Git worktrees provide isolated working directories for each builder, enabling parallel development without conflicts.

#### Worktree Creation

When spawning a builder (`afx spawn 3 --protocol spir`):

1. **Generate IDs**: Create builder ID and branch name
   ```
   builderId: "0003"
   branchName: "builder/0003-feature-name"
   worktreePath: ".builders/0003"
   ```

2. **Create Branch**: `git branch builder/0003-feature-name HEAD`

3. **Create Worktree**: `git worktree add .builders/0003 builder/0003-feature-name`

4. **Setup Files**:
   - `.builder-prompt.txt`: Initial prompt for the builder
   - `.builder-role.md`: Role definition (from `codev/roles/builder.md`)
   - `.builder-start.sh`: Launch script for builder session
   - Root `.env` and shared `.codev/config.json`: symlinked into the worktree,
     along with configured `worktree.symlinks`
   - Personal `.codev/config.local.json`: when present in the main workspace,
     copied atomically into the builder as a regular-file snapshot so builder
     writes cannot mutate the main file; `afx setup` refreshes the snapshot
   - Configured `worktree.postSpawn` hooks: run after symlinks and the personal
     config snapshot are ready

#### Worktree Write-Guard (Issue #1018)

A builder worktree is **nested inside the main checkout** and byte-identical to it at the branch base. The `Write`/`Edit` tools require absolute paths, so the builder model synthesizes one; when it anchors at the inferred canonical repo root instead of its worktree cwd, the `.builders/<id>/` segment is dropped and the write silently lands in the main checkout. This is intrinsic model/CLI path-synthesis behavior that drifts across upgrades, so instructions/memory don't hold — only a deterministic guard does.

The guard is a Claude **PreToolUse hook**, installed per-worktree at spawn time through the existing `HarnessProvider.getWorktreeFiles()` → `writeWorktreeFiles()` path (`CLAUDE_HARNESS` only — `PreToolUse` is Claude-specific). `buildWorktreeGuardFiles()` (`packages/codev/src/agent-farm/utils/worktree-write-guard.ts`, the single source of truth) emits two files:

- `.claude/hooks/worktree-write-guard.cjs` — a self-contained Node hook (no project imports; ships as a TS string constant since `tsc` copies no assets). It denies any `Write`/`Edit` whose `file_path` resolves outside the worktree root, allowlisting temp dirs (`/tmp`, `/private/tmp`, `$TMPDIR`) and `$HOME/.claude` (builder memory/config). Paths are canonicalized via realpath-of-longest-existing-ancestor (handles non-existent new files and macOS `/tmp`→`/private/tmp`). **Fail-open** on any error so it never bricks a session.
- `.claude/settings.local.json` — wires the hook on `Write|Edit|MultiEdit`, baking the worktree root in as `CODEV_WORKTREE_ROOT` (deterministic) with `git rev-parse --show-toplevel` as a runtime fallback.

Scope: write surface only. Reads are untouched, preserving codev's intentional cross-checkout reads (architect reads builder threads, sibling-thread reads). The complementary control for the Bash write surface (`>`, `cp`, `tee`) is relative-path discipline (cwd = worktree), documented in `roles/builder.md`. The architect session is unaffected — it launches via `buildRoleInjection` in the main checkout and never receives the hook (and modifying `main` is its job by design). The consult sub-agent read-surface sibling (#1092) is a separate fix.

#### Directory Structure

```
project-root/
├── .builders/                    # All builder worktrees
│   ├── 0003/                     # Builder for spec 0003
│   │   ├── .builder-prompt.txt   # Initial instructions
│   │   ├── .builder-role.md      # Builder role content
│   │   ├── .builder-start.sh     # Launch script
│   │   └── [full repo copy]      # Complete working directory
│   ├── task-A1B2/                # Task-based builder
│   │   └── ...
│   └── worktree-C3D4/            # Interactive worktree
│       └── ...
└── .agent-farm/                  # State directory
    └── state.db                  # SQLite database
```

#### Builder Modes

Builders can run in two modes:

| Mode | Flag | Behavior |
|------|------|----------|
| **Strict** (default) | `afx spawn XXXX --protocol spir` | Porch orchestrates - runs autonomously to completion |
| **Soft** | `afx spawn XXXX --protocol spir --soft` | AI follows protocol - architect verifies compliance |

**Strict mode** (default for `--project`): Porch orchestrates the builder with automated gates, 3-way consultations, and enforced phase transitions. More likely to complete autonomously.

**Soft mode**: Builder reads and follows the protocol document, but you monitor and verify compliance. Use `--soft` flag or non-project modes (task, shell, worktree).

#### Builder Types

| Type | Flag | Worktree | Branch | Default Mode |
|------|------|----------|--------|--------------|
| `spec` | `--project/-p` | Yes | `builder/{id}-{name}` | Strict (porch) |
| `task` | `--task` | Yes | `builder/task-{id}` | Soft |
| `protocol` | `--protocol` | Yes | `builder/{protocol}-{id}` | Soft |
| `shell` | `--shell` | No | None | Soft |
| `worktree` | `--worktree` | Yes | `builder/worktree-{id}` | Soft |
| `bugfix` | `--issue/-i` | Yes | `builder/bugfix-{id}` | Soft |

#### Cleanup Process (Spec 1448)

`afx cleanup` removes a builder's worktree and local branch when its lane is finished, for every builder type, and keeps it otherwise. The decision is `lib/cleanup-verdict.ts` (`evaluateCleanup`): read-only, four parts, every failing part named.

1. **The PR is merged.** `--force` waives this part and nothing else.
2. **Nothing would be lost.** `codev check worktree`'s data checks, through the same code (`assessWorktree`, with no `check.skip`), plus initialized submodules. Spawn's own files (`builder-scaffold.ts`) do not count. What the copy below cannot or does not take (a symlink, a nested repository, an unreadable file or folder) is a reason here, so nothing first fails at the copy, after the session is stopped (#2347).
3. **Nothing uses the worktree.** A process whose working directory or command line is in it (`worktree-users.ts`), or a `cleanup.integrationPaths` entry resolving into it. Cleanup stops the builder's own shellper and orphan shellpers itself; any other terminal blocks. A process table that cannot be read fails closed.
4. **No hold.** A `git worktree lock`: Codev's hold (`afx hold`, a one-line JSON record naming the setter, `lib/worktree-hold.ts`) or a foreign lock.

Kept: exit 1, every reason printed, nothing changed (the session and the row stay). Finished, in order:

1. Stop the session, then re-check with the same checks, as close to removal as possible.
2. Copy the keep-list files and spawn's files to `~/.agent-farm/kept/<workspace>/<dir>/`, with a `<dir>.kept.json` record beside the folder.
3. Delete spawn's files and remove the worktree with non-force `git worktree remove`. On Windows, cleanup removes the directory without following links, then runs `git worktree prune` (Spec 1658).
4. Delete the local branch at the judged tip.
5. Verify the removal, then remove the row.

The remote branch is never deleted. A failure after action began exits 2, with the row kept and what remains named. A re-run resumes: it reuses its own kept folder, and when the worktree is already gone it judges the branch alone. `--keep-worktree` stops the session and removes the row only. The worktree then stays reachable through the left-behind fallback (`lib/cleanup-target.ts`: a `.builders/<dir>` worktree with no row). Exit codes: 0 done, 1 kept by the rule, 2 the command failed.

### Tower Single Daemon Architecture (Spec 0090, decomposed in Spec 0105)

As of v2.0.0 (Spec 0090 Phase 4), Agent Farm uses a **Tower Single Daemon** architecture. The Tower server manages all projects directly - there are no separate dashboard-server processes per project. As of Spec 0105, the monolithic `tower-server.ts` was decomposed into focused modules (see "Server Architecture" below for the full module table).

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Tower Server (port 4100)                             │
│          HTTP server + WebSocket multiplexer + Terminal Manager              │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌─────────────────────┐    ┌─────────────────────┐                         │
│  │   Workspace A       │    │   Workspace B       │                         │
│  │   /workspace/enc(A)/│    │   /workspace/enc(B)/│                         │
│  │                     │    │                     │                         │
│  │  ┌───────────────┐  │    │  ┌───────────────┐  │                         │
│  │  │ Architect     │  │    │  │ Architect     │  │                         │
│  │  │ (shellper)    │  │    │  │ (shellper)    │  │                         │
│  │  └───────────────┘  │    │  └───────────────┘  │                         │
│  │  ┌───────────────┐  │    │  ┌───────────────┐  │                         │
│  │  │ Shells        │  │    │  │ Builders      │  │                         │
│  │  │ (shellper)    │  │    │  │ (shellper)    │  │                         │
│  │  └───────────────┘  │    │  └───────────────┘  │                         │
│  └─────────────────────┘    └─────────────────────┘                         │
│                                                                              │
│  ┌─────────────────────────────────────────────────────────────────────┐    │
│  │                    workspaceTerminals Map (in-memory)                  │    │
│  │  Key: workspacePath → { architect?: terminalId,                        │    │
│  │                       builders: Map<builderId, terminalId>,          │    │
│  │                       shells: Map<shellId, terminalId> }             │    │
│  └─────────────────────────────────────────────────────────────────────┘    │
│                                                                              │
│  ┌─────────────────────────────────────────────────────────────────────┐    │
│  │                    TerminalManager (node-pty sessions)               │    │
│  │  - Spawns PTY sessions via node-pty or attaches to shellper         │    │
│  │  - createSessionRaw() for shellper-backed sessions (no spawn)       │    │
│  │  - Maintains ring buffer (1000 lines) per session                    │    │
│  │  - Handles WebSocket broadcast to connected clients                  │    │
│  │  - shutdown() preserves shellper-backed sessions                     │    │
│  └─────────────────────────────────────────────────────────────────────┘    │
│  ┌─────────────────────────────────────────────────────────────────────┐    │
│  │                 SessionManager (shellper orchestration)              │    │
│  │  - Spawns shellper-main.js as detached OS processes                 │    │
│  │  - Connects ShellperClient to each shellper via Unix socket         │    │
│  │  - Reconnects to living shellpers after Tower restart               │    │
│  │  - Auto-restart for architect sessions (SPAWN frame)                │    │
│  │  - Cleans up stale sockets on startup                               │    │
│  └─────────────────────────────────────────────────────────────────────┘    │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                    WebSocket /workspace/<enc>/ws/terminal/<id>
                                    │
              ┌─────────────────────┴─────────────────────┐
              │                                           │
              ▼                                           ▼
   ┌──────────────────┐                       ┌──────────────────┐
   │  React Dashboard │                       │  React Dashboard │
   │  (Project A)     │                       │  (Project B)     │
   │  xterm.js tabs   │                       │  xterm.js tabs   │
   └──────────────────┘                       └──────────────────┘
```

#### Key Architectural Invariants

**These MUST remain true - violating them will break the system:**

1. **Single PTY per terminal**: Each architect/builder/shell has exactly one PtySession in TerminalManager (either node-pty direct or shellper-backed)
2. **workspaceTerminals is the runtime source of truth**: The in-memory Map tracks which terminals belong to which workspace
3. **SQLite (global.db) tracks terminal sessions and workspace metadata**: Shellper metadata (`shellper_socket`, `shellper_pid`, `shellper_start_time`), custom labels (Spec 468), and workspace associations persist across restarts
4. **Tower serves React dashboard directly**: No separate dashboard-server processes - Tower serves `/workspace/<encoded>/` routes
5. **WebSocket paths include workspace context**: Format is `/workspace/<base64url>/ws/terminal/<id>`

##### Two route tables, and why a "working" endpoint can still 404 for the dashboard (Issue 1450)

`tower-routes.ts` dispatches HTTP through **two independent tables**, and registering in one
does not register in the other:

| | Tower-level `ROUTES` map (~`:180`) | Workspace-scoped dispatcher (`handleWorkspaceRoutes`) |
|---|---|---|
| URL | `/api/<thing>` | `/workspace/<base64url>/api/<thing>` |
| Callers | CLI (`afx …` via the Tower client), direct HTTP | **The React dashboard** |
| Workspace | from `?workspace=`, else "first known" | decoded + normalized from the URL prefix |

The dashboard's `getApiBase()` returns `'./'`, so every call it makes is **relative** and lands
in the second table. It never decodes its own workspace path — the server resolves it from the
prefix, which is why workspace-scoped handlers take a `workspaceOverride` argument
(`handleOverview`, `handleAnalytics`, `handleInboxList`) that **wins over** `?workspace=` so a
query param cannot redirect a scoped call to another workspace's data.

Consequence: a CLI-facing endpoint being live and tested says nothing about whether the
dashboard can reach it. `GET /api/inbox` had backed `afx inbox` since Spec 1313 while
`./api/inbox` 404'd for the dashboard. When wiring a dashboard feature to an existing endpoint,
check the workspace-scoped dispatcher, not just the `ROUTES` map. The exact-vs-prefix match
there is also a security boundary: matching `'inbox'` exactly keeps `inbox/:id` (body-bearing)
and `inbox/:id/dismiss` (mutating) unreachable from the browser surface.

#### State Split Problem & Reconciliation

**WARNING**: The system has a known state split between:
- **SQLite (global.db)**: Persistent terminal session metadata (including `shellper_socket`, `shellper_pid`, `shellper_start_time`) and workspace associations
- **In-memory (workspaceTerminals)**: Runtime terminal state

On Tower restart, `workspaceTerminals` is empty but SQLite retains terminal session metadata. The reconciliation strategy (`reconcileTerminalSessions()` in `tower-terminals.ts`) uses a **dual-source approach**:

1. **Phase 1 -- Shellper reconnection**: For SQLite rows with `shellper_socket IS NOT NULL`, attempt `SessionManager.reconnectSession()`. Validates PID is alive and start time matches. On success, creates a PtySession via `TerminalManager.createSessionRaw()` and wires it with `attachShellper()`. Receives REPLAY frame for output continuity.
2. **Phase 2 -- SQLite sweep**: Stale rows (no matching shellper) are cleaned up. Orphaned non-shellper processes are killed. Shellper processes are preserved (they may be reconnectable later). Every signal the reconcile sends goes through `signalRecordedProcess` (`servers/recorded-process.ts`, #2221), which signals a recorded id only when the process running under it matches the row (a shellper: program, socket and start time; a terminal's own process: start time); a live one it cannot identify is left alone and its row kept.

This dual-source strategy (SQLite + live shellper processes) ensures sessions survive Tower restarts when backed by shellper processes.

#### Server Architecture (Spec 0105: Tower Decomposition)

- **Framework**: Native Node.js `http` module (no Express)
- **Port**: 4100 (Tower default)
- **Security**: Localhost binding only (see Security Model section)
- **State**: In-memory `workspaceTerminals` Map + SQLite for terminal sessions and workspace metadata

**Module decomposition** (Spec 0105): The monolithic `tower-server.ts` was decomposed into focused modules with dependency injection. The orchestrator (`tower-server.ts`) creates the HTTP server and initializes all subsystems, delegating work to specialized modules:

| Module | Purpose |
|--------|---------|
| `tower-server.ts` | **Orchestrator** -- creates HTTP/WS servers, initializes subsystems, wires dependency injection, handles graceful shutdown |
| `tower-routes.ts` | All HTTP route handlers (~30 routes). Receives a `RouteContext` from the orchestrator. |
| `tower-instances.ts` | Project lifecycle: `launchInstance()`, `getInstances()`, `stopInstance()`, `stopTerminal()`, known project registration, directory suggestions |
| `tower-terminals.ts` | Terminal session CRUD, file tab persistence, shell ID allocation, `reconcileTerminalSessions()`, gate watcher, terminal list assembly |
| `tower-websocket.ts` | WebSocket upgrade routing and bidirectional WS-to-PTY frame bridging (`handleTerminalWebSocket()`) |
| `tower-utils.ts` | Shared utilities: rate limiting, path normalization, `isTempDirectory()`, MIME types, static file serving, `buildArchitectArgs()` |
| `tower-types.ts` | TypeScript interfaces: `TowerContext`, `WorkspaceTerminals`, `SSEClient`, `RateLimitEntry`, `TerminalEntry`, `InstanceStatus`, `DbTerminalSession` |
| `tower-tunnel.ts` | Cloud tunnel client lifecycle, config file watching, metadata refresh |
| `statistics.ts` | Statistics aggregation service: GitHub metrics, builder throughput, consultation breakdown. 60s in-memory cache. (Spec 456) |

**Dependency injection pattern**: Each module exports `init*()` and `shutdown*()` lifecycle functions. The orchestrator calls `initTerminals()`, `initInstances()`, and `initTunnel()` at startup (in dependency order), and the corresponding shutdown functions during graceful shutdown. Modules receive only the dependencies they need via typed interfaces (e.g., `TerminalDeps`, `InstanceDeps`, `RouteContext`).

#### Tower API Endpoints (Spec 0090)

**Tower-level APIs (port 4100):**

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/` | Serve Tower dashboard HTML |
| `GET` | `/health` | Health check (uptime, memory, active projects, process census) |
| `GET` | `/health/live` | Liveness + version, no work done (#1977): what every CLI command's Tower check probes (falls back to `/health` on an older Tower) |
| `GET` | `/api/workspaces` | List all workspaces with status |
| `GET` | `/api/workspaces/:enc/status` | Get workspace status (terminals, gates) |
| `POST` | `/api/workspaces/:enc/activate` | Activate workspace (creates `main` architect terminal) |
| `POST` | `/api/workspaces/:enc/architects` | Register an additional named architect (Spec 755) |
| `POST` | `/api/workspaces/:enc/deactivate` | Deactivate workspace (kills all architect terminals + builders + shells) |
| `GET` | `/api/status` | Legacy: Get all instances (backward compat) |
| `POST` | `/api/launch` | Legacy: Launch instance (backward compat) |
| `POST` | `/api/stop` | Stop instance by workspacePath |
| `GET` | `/api/browse?path=` | Directory autocomplete for project selection |
| `GET` | `/api/machine` | The machine report, `MachineStatus` (Spec 2041; `afx machine --json`) |
| `GET` | `/api/machine/agents` | The Workspaces tab's tree and the Overview's Workspaces block, `MachineAgentsReport` (Spec 2045, #2060): every known workspace, and each running one's architects and builders. Issue #2492: an architect or builder row with a live, writable PTY session carries its `terminalId` and `harness` (both optional, identifiers only), only where the caller may already open that terminal: the local read with the Tower key, and through Codev Cloud while the tunnel is connected to a registered server (`liveTerminalsAllowed` in `tower-routes.ts`; otherwise `withoutLiveTerminals` strips them). A peer Tower's read never carries them (`peer-reads.ts`' allowlist). Builder rows also carry `estimateAt`, `estimateChangedAt` and `phaseSince` on every path |
| `GET` | `/api/machine/decisions` | The Attention tab's list and the Overview's Attention block, `MachineDecisionsReport` (Spec 2045, #2060; Spec 2209): each running workspace's decisions file, its `## Open` section parsed, with the questions and answers Tower keeps laid over it (`withThreads`) and its stuck terminals (Spec 2294), and the Machine Manager's |
| `GET` | `/api/machine/usage` | The Overview's Machine charts and the owner's usage, `MachineUsageReport` (Spec 2093): the load and memory in use over 24 h (`servers/load-history.ts`: a sample a minute from Tower's start, in memory only, served as 5-minute peaks with the latest sample), each harness's quota (`servers/quota/`, below), the tokens per workspace (`servers/session-tokens/`, below) and the owner's time per workspace (`servers/owner-time.ts`, below); never on `/api/machine` |
| `GET`, `POST` | `/api/site…`, `/api/site-manager…` | The same routes under their names before Codev 4.0.1 (Issue #2126): each answers 410 `RENAMED`, saying this Tower is newer and naming the new route, so a 4.0.0 client says why. No route answers under both names (`RETIRED_MACHINE_ROUTES`) |
| `GET` | `/pane/:name` | The landing page's pane script and stylesheet, keyless; `?v=<hash>` answers immutable, gzipped when accepted (Spec 2045) |
| `POST` | `/api/create` | Create new project (codev init + activate) |
| `GET` | `/api/events` | SSE stream for push notifications |
| `POST` | `/api/notify` | Broadcast notification to SSE clients |
| `GET`, `PUT` | `/api/conversation-view/setting` | The owner's conversation view setting, `on` or `off`, one for the whole Tower (Spec 2136); also served under each workspace's `api/` |

**SSE event types** broadcast on `/api/events` (each arrives as a JSON envelope `{ type, title, body, workspace?, id }` on the `data:` field):

| Type | Emitted when | `body` payload |
|------|--------------|----------------|
| `overview-changed` | Overview cache invalidated | Human-readable string |
| `notification` | `POST /api/notify` called | Caller-supplied string |
| `builder-spawned` | Tower registers a new builder terminal (in `handleTerminalCreate`) | JSON-stringified `BuilderSpawnedPayload`: `{ terminalId, roleId, workspacePath }` (see `packages/types/src/sse.ts`) |
| `conversation-view-setting` | The conversation view setting is written (Spec 2136) | The new value: every open page applies it at once |
| `connected` | SSE client first connects | Client id |
| `heartbeat` | Every 30s keepalive | `:heartbeat` (not JSON) |

Clients may ignore unknown event types — older clients silently drop `builder-spawned`, and newer clients fall back to `overview-changed` when connected to older Tower builds.

**Workspace-scoped APIs (via Tower proxy):**

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/workspace/:enc/` | Serve React dashboard for workspace |
| `GET` | `/workspace/:enc/api/state` | Get workspace state (architect, builders, shells) |
| `POST` | `/workspace/:enc/api/tabs/shell` | Create shell terminal for workspace |
| `DELETE` | `/workspace/:enc/api/tabs/:id` | Close a tab |
| `POST` | `/workspace/:enc/api/stop` | Stop all terminals for workspace |
| `GET` | `/workspace/:enc/api/statistics` | Aggregated statistics (GitHub, builders, consultation) (Spec 456) |
| `GET` | `/workspace/:enc/api/conversation/:terminalId/stream` | The conversation view's stream of an agent's session (Spec 2136): SSE, below |
| `GET` | `/workspace/:enc/api/conversation/:terminalId/entries?before=&limit=` | "Show earlier": the entries before a cursor (Spec 2136) |
| `POST` | `/workspace/:enc/api/paste-image` | An image's or a document's bytes, for the terminal view's paste, VS Code's and the conversation view's attachments (Issue #252, Spec 2337, Issue #2460): PNG, JPEG, GIF, WebP or PDF by their first bytes, or text under `?name=` with a text extension (else 415), at most `PASTE_IMAGE_MAX_BYTES` (else 413); answers `{ path }` alone. Kept in `<AGENT_FARM_DIR>/paste-images` (`servers/paste-images.ts`). The same handler answers `POST /api/paste-image` at Tower's root, for Tower's own page (the Machine Manager's conversation and terminal, machine shells, the Attention view; Issue #2395): behind the key, not tunnel-blocked, and not under the peer entry point |
| `WS` | `/workspace/:enc/ws/terminal/:id` | WebSocket terminal connection |

**Note**: `:enc` is the workspace path encoded as Base64URL (RFC 4648). Example: `/Users/me/project` → `L1VzZXJzL21lL3Byb2plY3Q`

**Terminal API (global):**

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/terminals` | Create PTY session |
| `GET` | `/api/terminals` | List all PTY sessions |
| `GET` | `/api/terminals/:id` | Get PTY session metadata |
| `DELETE` | `/api/terminals/:id` | Kill PTY session |
| `POST` | `/api/terminals/:id/resize` | Resize PTY session. **200** with the APPLIED dims; **409 `RESIZE_DROPPED`** when the session exists but the resize never reached its process (dims unchanged); **404** only for an unknown id (#1482). With `viewer` + `kind: "attach"`, a take by `attach:<viewer>`; without, nobody holds afterwards; **400** for a bad size or viewer id (Spec 2202) |
| `GET` | `/api/terminals/:id/viewers` | The size, its holder, who set it (how, when), and each connected window's wanted size (Spec 2202) |
| `DELETE` | `/api/terminals/:id/viewers/:viewer` | `afx attach` releasing its hold; the size is unchanged (Spec 2202) |
| `GET` | `/api/terminals/:id/output` | Get ring buffer output |
| `WS` | `/ws/terminal/:id` | WebSocket terminal connection |

#### Multi-architect routing (Spec 755)

A workspace can host more than one architect terminal. The data model:

- **In-memory**: `WorkspaceTerminals.architects: Map<string, string>` (name → `terminalId`). The first architect is named `main` by default; subsequent architects auto-number to `architect-2`, `architect-3`, ... unless the user supplies a name via `afx workspace add-architect --name <name>`. Validation lives in `packages/codev/src/agent-farm/utils/architect-name.ts`.
- **Local `state.db`**: `architect.id TEXT PRIMARY KEY` (no longer a singleton). `setArchitect(...)` writes the `main`-named row for backward-compat; `setArchitectByName(name, ...)` is the multi-architect setter.
- **Global `~/.agent-farm/global.db`**: `terminal_sessions.role_id` stores the architect's name (previously NULL for architects). Crash recovery / reconnect uses this to re-key `entry.architects` by name.

The routing chain when a builder runs `afx send architect "..."`:

1. **CLI** — `commands/send.ts` populates the request body's `from` field with the builder's ID (detected from the worktree path).
2. **handleSend** (`tower-routes.ts`) — parses `to` once with the shared parser (`parseAddress`, `@cluesmith/codev-sdk/address`, through `parseTarget`) into a structured `AgentAddress`, and passes it with the sender (`from` id and its workspace) to the resolvers. A string that does not parse is refused with the parser's reason; nothing downstream sees address text.
3. **resolveTarget** (`tower-messages.ts`) — finds the workspace the address names (`locateWorkspace`: by address name, else the sender's own), then the agent in it: a named architect by name after the builder rule, bare `architect` via `resolveAgentInWorkspace`, anything else as a builder id (exact, then tail) and then a shell id. `resolveAgentInRegistry` takes the same address and applies the same workspace lookup and the same builder rule against global.db, which is what lets a message for an agent with no live terminal be held.
4. **resolveAgentInWorkspace** — applies four rules:
   - Single-architect fast path (`size === 1 && has('main')`) returns the `main` terminal without touching `state.db`. Guarantees latency parity for solo-architect users.
   - Builder sender with matching `spawnedByArchitect` → that architect.
   - Builder sender with `spawnedByArchitect` no longer registered → `main` fallback; if `main` is absent, verbatim "architect-gone" error.
   - Builder sender with NULL `spawnedByArchitect` (legacy row) → `main` fallback; if `main` is absent, verbatim "legacy-builder" error.
   - Non-builder sender → `main` (or first registered).
5. **architect:<name>** — same builder-context check; if the sender's `spawnedByArchitect` doesn't match `<name>`, rejected with the spoofing error. A named architect in ANOTHER workspace is never the builder's own, so it is refused (`REFUSED`) with that workspace's front door in the message (`refusalToNameArchitect`).

**Builder-context detection** is via SQLite row presence: `lookupBuilderSpawningArchitect(builderId, workspacePath)` returns `string | null | undefined` distinguishing "explicit name" / "legacy row" / "not a builder." Tower side opens the workspace's `state.db` readonly (mirrors the `servers/overview.ts` pattern); CLI side falls back to the singleton `getDb()`.

**Backward compatibility invariants**:
- `/api/state` response shape preserved: `state.architect` remains scalar, populated from `main` (or first registered).
- `state.ts:loadState()` returns the `main`-first architect via the same scalar shim.
- Single-architect workspaces show byte-for-byte identical behavior.

**CI guardrail**: `spec-755-guardrail.test.ts` fails the build if `entry.architect` (singular accessor) reappears in production code.

#### Dashboard UI (React + Vite, Spec 0085)

As of v2.0.0 (Spec 0085), the dashboard is a React + Vite SPA replacing the vanilla JS implementation:

```
packages/codev/dashboard/
├── src/
│   ├── components/
│   │   ├── App.tsx              # Root layout (split pane desktop, single pane mobile)
│   │   ├── Terminal.tsx         # xterm.js wrapper with WebSocket client
│   │   ├── TabBar.tsx           # Tab management (builders, shells, annotations)
│   │   ├── WorkView.tsx         # Work view: builders, PRs, backlog (Spec 0126)
│   │   ├── StatisticsView.tsx  # Statistics tab: GitHub, Builder, Consultation metrics (Spec 456)
│   │   ├── TeamView.tsx         # People tab (id `team`): member cards, messages, GitHub activity, review-blocking (Spec 587, 694)
│   │   ├── DecisionsView.tsx    # Attention tab: open items as cards by kind, questions, ruling form, held drafts (Spec 1819, 2209)
│   │   ├── BuilderCard.tsx      # Builder card with phase/gate indicators (Spec 0126)
│   │   ├── PRList.tsx           # Pending PR list with review status (Spec 0126)
│   │   ├── BacklogList.tsx      # Backlog grouped by readiness (Spec 0126)
│   │   ├── OpenFilesShellsSection.tsx  # Open shells (running/idle) + files (Spec 467)
│   │   ├── FileTree.tsx         # File browser
│   │   └── SplitPane.tsx        # Resizable panes
│   ├── hooks/
│   │   ├── useTabs.ts           # Tab state from /api/state polling
│   │   ├── useBuilderStatus.ts  # Builder status polling
│   │   ├── useOverview.ts       # Overview data polling (Spec 0126)
│   │   ├── useStatistics.ts    # Statistics data fetching with tab activation refresh (Spec 456)
│   │   ├── useTeam.ts           # Team data fetching with fetch-on-activation (Spec 587)
│   │   ├── useDecisions.ts      # Attention tab polling while the tab is active and visible (Spec 1819)
│   │   └── useMediaQuery.ts     # Responsive breakpoints
│   ├── lib/
│   │   ├── api.ts               # REST client + getTerminalWsPath() + overview API
│   │   ├── constants.ts         # Breakpoints, configuration
│   │   └── scrollController.ts  # Terminal scroll state machine (Spec 627)
│   └── main.tsx
├── dist/                         # Built assets (served by tower-server)
├── vite.config.ts
└── package.json
```

**Building**: `pnpm build` in `packages/codev/` builds `apps/web` as part of the graph-derived workspace-dependency closure, then copies `apps/web/dist` into `dashboard-dist` via the `copy-dashboard` step (Issue #1352). Output: ~64KB gzipped.

**Terminal Component** (`Terminal.tsx`):
- xterm.js with `customGlyphs: true` for crisp Unicode block elements
- WebSocket connection to `/ws/terminal/<id>` using hybrid binary protocol
- DA (Device Attribute) response filtering: buffers initial 300ms to catch `ESC[?...c` sequences
- Canvas renderer with dark theme
- **ScrollController** (Spec 627, `dashboard/src/lib/scrollController.ts`): Unified scroll state machine with lifecycle phases (`initial-load` → `buffer-replay` → `interactive`). Replaces the previous three competing mechanisms (safeFit, scroll monitor setInterval, post-flush setTimeout). Event-driven, no polling. Provides `safeFit()`, `beginReplay()`/`endReplay()`, `enterInteractive()`, `reset()` (for reconnection), and `suppressFit()`/`unsuppressFit()`.
- **Persistent prop** (Spec 0104): Accepts `persistent?: boolean`. When `persistent === false`, renders a yellow warning banner: "Session persistence unavailable -- this terminal will not survive a restart". Prop flows from `/api/state` through `useTabs` hook → `Tab` interface → `App.tsx` → `Terminal.tsx`.
- **Mobile IME bridge** (Issue #1883, `apps/web/src/lib/imeInput.ts`): on `(pointer: coarse)` the bridge, not xterm, sends soft-keyboard edits, as DELs plus new text against a mirror of what the PTY holds. **Invariant: every PTY writer that bypasses `term.onData` must call the bridge's `noteForeignInput()`**. Otherwise a later autocorrect deletes or resends the wrong text. `onData` itself rebases only for input it actually sends, and never for terminal replies.

**Tab System**:
- Architect tab (always present when running)
- Builder tabs (one per spawned builder)
- Utility tabs (shell terminals, filtered to exclude stale entries with pid=0)
- File tabs (annotation viewers)
- Each tab carries a `persistent?: boolean` field sourced from `/api/state`

**Work View** (Spec 0126):
- Default tab, replaces legacy StatusPanel
- Three sections: Active Builders, Pending PRs, Backlog & Open Bugs
- Data from `/api/overview` endpoint (GitHub + filesystem derived)
- Collapsible file panel at bottom with search bar

**Statistics View** (Spec 456):
- Second static tab (`∿ Stats`), non-closable, always-mounted with CSS display toggling
- Three collapsible sections: GitHub metrics, Builder throughput, Consultation breakdown
- Data from `/api/statistics?range=<7|30|all>` endpoint with 60s server-side cache
- Backend aggregates from GitHub CLI (`gh pr list --state merged`, `gh issue list`), MetricsDB (`~/.codev/metrics.db`), and active builder count from Tower workspace terminals
- No auto-polling; refreshes on tab activation, range change, or manual Refresh button
- `useStatistics(isActive)` hook manages fetch lifecycle with tab activation detection
- `+ Shell` button in header for creating shell terminals

**Team View** (Spec 587), labelled **People** in the dashboard and the VS Code sidebar (#2060; ids, types and the `team` command keep "team"):
- Conditional tab — only appears when `codev/team/people/` has 2+ valid member files
- `teamEnabled` boolean in `DashboardState` controls tab visibility (set by `hasTeam()` in `/api/state`; false for a stopped workspace, whose team folder is not read, #2156)
- Member cards: name, role badge, GitHub handle link, clickable issue/PR title lists, recent activity counts (last 7 days)
- Combined activity feed: unified reverse-chronological timeline of merged PRs and closed issues across all members
- Message log from `codev/team/messages.md` displayed in reverse chronological order
- Data from `/api/team` endpoint — members enriched with batched GraphQL GitHub data
- Fetch-on-activation pattern (like Statistics), manual refresh button, no polling
- `useTeam(isActive)` hook manages fetch lifecycle
- Graceful degradation: shows member cards without GitHub data when API unavailable
- Backend: `team.ts` (parsing), `team-github.ts` (GraphQL), `MessageChannel` interface for extensibility
- CLI: `team list`, `team message`, `team update`, `team add` (standalone `team` CLI; `afx team` is deprecated). Hourly cron via `.af-cron/team-update.yaml`

**Attention View** (`DecisionsView`; Spec 1819, the Decisions tab until Spec 2209):
- A view of the workspace's pending-decisions file (`dashboard.decisionsFile`, workspace-relative, default `codev/state/pending-decisions.md`) that writes the owner's word back into it. The file holds the items and the words; the questions asked on the tab and their answers are Tower's, in `global.db`'s `attention_thread` table, so the file is no longer the only state. The file's writers are unchanged (the hub, and Tower for a ruling), and asking or answering never writes it.
- Kinds (Spec 2209): a `**Kind:** <kind>` line, the first non-blank line under an item's heading, makes it a `decision` (also the default without one), `task`, `information` or `operational` (`parse.ts`, `KIND_LINE_RE`); any other word is `unknown`, which takes no word. The lint checks each kind's words (`lint.ts`). The views group by kind (`workspace-views/.../kinds.ts`: Operational, Tasks, Decisions, Information), and every count of what waits on the owner is one rule, items with nothing under their word line, plus the open requests whose turn is the owner's (Spec 2269, `waitsOnOwner` in `db/attention-thread.ts`, sent as `waitingOn`, which every view reads): the latest question has an answer, or its inbox message was dismissed (#2295). An open request `main` is still answering, or whose message is still held, is never in it, nor called waiting: it is counted apart as responding (#2295), shown beside the waiting count (the top line says each count only when not zero; `workspace-views/.../counts.ts` holds the words in order, so a further count is one more word there), and carried as optional fields: the overview's `attention.responding` and `/api/machine`'s `openRequests: { waiting, responding }` per running workspace, which a workspace with no decisions file has too. The overview's `attention: { hasFile, waiting, responding? }` (`machine-decisions.ts`, from the parse cache) feeds the dashboard tab and the Cockpit, and the machine read feeds the Tower page and `afx machine attention`.
- Questions (Spec 2209, `servers/decisions/thread.ts`, `db/attention-thread.ts`): `POST /api/decisions/ask` `{ id, question, requestId }` records the question and saves its inbox message (`questionMessage`: `QUESTION <id> #<n>: <title>`, the owner's words after `> `, the answer command) in one transaction, then offers it through the gate to the architect the id names, else `main` (`questionRecipient`); a repeated `requestId` records and sends nothing. `POST /api/decisions/answer` `{ id, number, answer, from }` (`afx attention answer`) records an answer while the item is under `## Open`; `GET /api/decisions/thread?id=` (`afx attention show`) reads one item's thread, open or closed. Every read lays the threads over the parsed file just before sending it (`withThreads`): each recorded question joins the item's `qa` list after the hub's pasted entries, with its delivery read from the inbox row (`delivered`, `held` with the inbox's reason, `dismissed`); of a question's answers the last recorded is its answer and each earlier one is marked `superseded`, derived in `recordedEntries` from the rows (Issue #2248: no column, nothing deleted); and the document's `version` covers the threads. The parser, the parse cache and the ruling's write path know nothing of threads, and another Tower's `decisions` read is sent plain, since its paging compares the file's own `version`.
- The authenticated local dashboard report (`GET /api/machine/decisions`) and the workspace's
  Attention document carry the full follow-up posts for Tracking. The CLI and peer machine
  Attention read is a different projection: it queries active follow-up metadata directly, pages
  it after the items, and never projects a thread. Follow-ups enter neither the open-request count
  nor the Machine Manager comparer.
- The kept log (Spec 2303; tables under State Management). It is fed by the reads Tower already makes, with no timer and no read of its own: `DecisionsParseCache` tells its optional `seen` callback of each read that answered (the landing page, the overview, `afx machine`), and the tab's read and the ruling route tell `ThreadReader`'s optional `log`. All end in one `AttentionRecorder` (`servers/decisions/recorder.ts`, wired in `machine-decisions.ts`), so a new reader of the file that goes through the cache feeds the log with no call of its own. A list is stored once the file has read the same for a second (`SETTLE_MS`), so a file caught half-written does not close items; a ruling made on the page is stored at once; a stored version costs a map lookup and no query. The recorder never throws: a refused write is one line in Tower's log naming the workspace, with nothing of an item in it, and the next read tries again. What no read saw is not there. `GET /api/machine/attention-history` (`servers/attention-history.ts`, refused through the tunnel) serves `afx attention history` and `afx attention show` for a closed item. A workspace's Attention page History reads its closed items and ended requests (Spec 2338); use the CLI for ended follow-ups.
- Requests (Spec 2269): the owner's request to a workspace's `main`, a thread of its own in `attention_thread` (see State Management), never in the decisions file; the id predicate is `isRequestId`/`REQUEST_ID_PREFIX` in codev-types (the views keep a literal copy in `itemId.ts`, held to it by a test), and the lint refuses an item id starting `request.`. Routes, none of which reads the decisions file: `GET /api/decisions/requests` → `{ ok, requests: { to, workspaceName, open: [{ id, qa, waitingOn }] } }`; `POST /api/decisions/requests` `{ id?, text, requestId }`, a new request without `id` or the owner's reply on one with it, which records the words and saves the inbox message (`requestMessage`: `REQUEST <id> #<n> …`, the owner's words after `> `, the answer command) in one transaction, then offers it through the gate to `main` alone (no `main` registered: `no-recipient`); `POST /api/decisions/requests/done` `{ id }`, which inserts the Done row and, decided inside that transaction, sends `main` one `DONE <id>` line only when `main` still owed the latest answer. A repeated `requestId` is answered first, even after Done, and records and sends nothing. The answer and thread routes take a request id too: `afx attention answer` by any registered architect (`request-unknown` 404, `request-done` 409 once ended; the answer route then answers `{ ok, thread }`, not the document), and `afx attention show` prints a done one marked "(done)". `afx attention requests` lists the open ones, those `main` is responding to first. `GET /api/decisions` and each workspace of `GET /api/machine/decisions` carry `requests` (a workspace with no decisions file included), and the document's `version` covers them. The views draw a request form ("Ask <workspace>'s main architect"; the Tower page adds a selector of running workspaces with a registered `main`) and the requests as cards (thread, reply, Done): those that wait on the owner (answered, or dismissed) in a Requests group above the kinds, the rest in a Responding group below them (#2295; an answer moves the card, and `RequestCard` gives a reply being typed its focus and cursor back); the host's actions `sendRequest?`/`endRequest?` are optional, and a host without them shows requests read-only (VS Code's, today). A workspace with no decisions file has no Attention tab; its requests are made and read on the Tower page.
- Tracking a request (Spec 2299): `POST /api/decisions/requests/track` `{ id, answers? }`, where `answers` is how many answers the page showed, sets the request aside (State Management says how that is decided). Every read that carries `requests` carries `tracked` beside `open`, a request in one or the other, with `trackedAt` on either; `tracked` is absent from a Tower older than this, which is how the views and the CLI tell. The mark and one line to the Machine Manager are saved in one transaction and the line is offered after the response: `TRACK <id> in <workspace>, "<title>": …`, ending with the command that prints the thread (`afx attention show <id> --workspace <name or path>`), and `DONE <id> in <workspace>, …` when the owner ends a request that has a Track row, saved with the Done. Both are the owner's own words, so they go out as `[USER via Attention tab → manager]`, in machine scope, whatever the Machine Manager's state: unlike `afx send manager`, which is refused while it is off, the press works and the line is held. No held-mail notice is raised for them (`NOT_OWNERS_LINE_SQL` in `db/mailbox.ts`): the Machine Manager's senders are the ones told, and the owner is no agent. `main` is not told. The list is Tower's: `afx attention tracked` reads `GET /api/machine/decisions` for every running workspace and joins it to the address book. The Machine Manager cannot answer in a thread; its role has it ask the workspace's architect to.
- Conditional, then sticky tab: `decisionsEnabled` in `DashboardState` (set by `decisionsFilePresent()` in `/api/state`) adds it; `useTabs` keeps it for the page session, so a file deleted while the tab is open shows not-found and any held drafts instead of the tab vanishing. The flag reuses the configured path for up to 5 s (`/api/state` is polled every second); a config error makes it false, is logged once per workspace, and never fails `/api/state`. A stopped workspace answers false without its config being loaded (#2156).
- Routes: `GET /api/decisions` → `{ ok: true, document }` (the parsed `DecisionsDocument`); `POST /api/decisions/rule` with `{ id, fingerprint, word?, comment? }` → the re-parsed document. `GET /api/decisions/image?path=` (#1938) → the bytes of one image an item references: the only decisions route that takes a path, so it fails closed (relative to the decisions file's directory, `/` = workspace root; the realpath must be inside the workspace; png/jpg/jpeg/gif/webp/svg on both the link and its target; at most 10 MB; `nosniff` and a sandbox CSP). `GET /api/decisions/history` (Spec 2338, `handleDecisionsHistory`; the read in `servers/decisions/history.ts`) → `{ ok, topics, more }`, the workspace's last fifty topics that ended (kept items and done requests from the kept log, newest first, then the `## Ruled` lines the log does not hold, in the file's order), or with `?q=` those holding every word, matched in JavaScript over all of them; `?topic=<key>` → `{ ok, topic }`, one topic's card. It reads the log by the workspace's exact key (`ThreadReader.workspacePath`, never `keysOf`), decides which line is whose by the log's own rule (`assignClosingLines`, which `takeClosingLines` also calls), reads the file through `readFileText` (located and contained as the page's read does), and writes nothing: it does not tell the recorder it read. It is a `read` route, so it answers through the tunnel, unlike the machine-wide `attention-history`. All answer refusals as `{ ok: false, code, message }` with a status from `DECISIONS_REFUSAL_STATUS` (400 input, 404 not-found, 409 the file's or the workspace's state, 413/415 an image too large or not an image, 422 a structure the splice would break, 500 config or I/O). A workspace that is not running is refused `workspace-stopped` (409) before its config is loaded (#2156: Tower serves information only on running workspaces). Wire types in `packages/types/src/api.ts`.
- Server-side parsing (`servers/decisions/`): `grammar.ts` (a CommonMark subset: ATX headings and fences), `parse.ts` (items, options, the Q&A thread, the current ruling, a per-item SHA-256 fingerprint), `stamp.ts` (item timestamps to instants by `Intl` offset probing; ambiguous abbreviations and DST gaps/folds stay unconverted), `splice.ts` (pure: inserts the word and comment on the lines after `**Your word:**`, refuses anything else, and re-parses to verify).
- Writes (`file.ts`): the path is canonicalized (symlinks followed) on every read and write and refused outside the workspace; one `KeyedSerializer` per canonical path, so of two concurrent submits to an item the second refuses as already ruled; the file is replaced atomically by an fsynced temporary file renamed over it, keeping its mode and any symlink.
- Hub notice (#1828): after a write succeeds and its response is sent, the route calls a `notify` port with `rulingNotice()` (`notice.ts`: `RULED <id>: <word>` or `ANSWERED <id> in the owner's own words:` (Issue #2443), then the comment; a question asked in the tab's box is `QUESTION <id> #<n>:` and goes to the item's architect instead). `notifyHubOfRuling` in `tower-routes.ts` requires an architect registered as `main` — no fallback, since the registry's "first registered" order is by name (#1633) — so an offline `main` holds `no-live-pty` and a workspace without one is logged and skipped; it refuses a notice over `MAX_MESSAGE_BYTES`, enqueues one `mailbox` row (`from_agent` `DECISIONS_TAB_SENDER` from codev-types, which `formatMessageForTarget` frames as `[USER via Attention tab]`), runs the gated delivery and logs its outcome. Best-effort: a failure is logged, never returned; `handleRequest`'s catch skips its 500 once headers are sent.
- Race-safe polling (`useDecisions(isActive)`): a 2 s poll only while the tab is active and the page visible, skipping a tick while a fetch is in flight; a generation counter, bumped by each fetch and by `applyDocument` (a write's returned document), drops stale responses, so an old poll cannot overwrite a newer document.
- `DecisionsView` keeps drafts by item id, reconciled against every document; a draft whose item stops being writable (ruled elsewhere, moved out of `## Open`, duplicated, file gone) is held, copyable, until discarded. Bodies render through `renderMarkdown` from `@cluesmith/codev-artifact-canvas`; only literal `http(s)` links open, in a new tab, and other links are inert. Every image source that is not `http(s)` is parked in `data-decisions-src` in an inert document before the HTML reaches the page, so the browser never requests a workspace path itself; the view fetches it with the key, shows it as an object URL (revoked on cleanup), and shows a not-loaded note for a refusal or any other scheme (#1938). A click opens a workspace image on a page holding only an `<img>` of it, so an SVG never runs as a document of the dashboard's origin.
- The ruling card (Issue #2431, `DecisionCard` and `rulingState.ts` in `packages/workspace-views`): the page chooses no word (Issue #2439: `freshDraft` holds none), so an untouched card is no draft (no `data-codev-unsent`, never held) until the owner's first press or keystroke. Its words are buttons with `aria-pressed`, the chosen one pressed again taking it back (Issue #2443). Each page draws the card in its own colours and type, in three of its sizes (heading, body, small), and no line on it only explains; the palette of Issue #2443 is an opt-in on the Attention root (`data-attention-palette="warm"`, apps/web `attention.css`) that no host sets today. Its one box ("Your own answer, a note, or a question") is the draft's comment: `Ask its architect` sends it as a question (`onAskNote`, the draft's own `asked` request id, refused into `Draft.refusal`), and no ruling can be sent while that question is out, so the text never goes twice; a question box (`AskForm`, `ruling.questions`) remains only on a card that takes no word, and `reconcile` folds a question typed there (a live `ruling.questions` draft) into the draft's comment once its item takes a word; a question already held at the top (#2244) stays held, with its own Send, and still goes before a word sent on its item. The ruling form is a `div.decisions-form`, not a `<form>`: only its send button (`Send “<word>”`, `Send my own answer`, an inert `aria-disabled` `Choose a word or type your answer`, whose press puts the focus in the box) or Ctrl/Cmd+Enter in the box sends, and a page that looks for a field's send control by `closest('form')` must also know that form (`apps/web/src/lib/visibleArea.ts` `submitOf`). `rule()` answers `DecisionRuleResult`, today's kinds plus `not-known` (sent or perhaps sent, no readable answer; Tower's web host for a rule with no readable answer, the VS Code bridge for unreachable or unreadable but not a refused connection); a throw and no answer within `RULING_ANSWER_MS` (30 s) read the same. A not-known card is read-only with Read again (`host.read()`, never `rule()`); any read may finish it (done, or held), only a pressed Read again makes it live. That state lives in the store beside `submitting`, so a Machine row that unmounts its card loses none of it. The store tells its page of each finished ruling through `useRulingState`'s sixth argument (`onRulingDone`); each list owns its done line (`role="status"`, outside the cards) and where the focus goes next.

**Responsive Design**:
- Desktop (>768px): Split-pane layout with file browser sidebar
- Mobile (<768px): Single-pane stacked layout, 40-column terminals

### The Machine Manager and Machine Scope (Specs 2041, 2225)

Every agent belongs to a workspace except one per Tower: the **Machine Manager**, in **machine scope** (Invariant 12). Machine scope also holds the person's own shells on the machine, opened from the landing page (**Machine shells**, below), which are terminals, not agents. It sets workspaces up and tears them down, watches what they share (load, memory, disk), keeps the machine fit (`codev doctor`, `codev update`), and answers about the machine. It passes a workspace's work (research, analysis, design) to that workspace's main architect rather than doing it itself (#2282), and never approves a gate; its role prompt (`roles/machine-manager.md`, skeleton only, overridable at `~/.codev/roles/`) carries that, not a permission matrix.

**Session** (`servers/machine-manager.ts`): a persistent shellper-backed terminal of type `machine-manager` with a NULL `workspace_path`; its resumable conversation id and harness are in the one-row `machine_manager` table (migration v22, a table rebuild, since SQLite cannot alter a CHECK). Codev 4.0.0 called it the Site Manager: migration v25 (Issue #2126) rewrites a `site-manager` row to `machine-manager` in place and moves the `site_manager` table's row into `machine_manager`, so Tower reconnects a running one rather than starting a second. A session 4.0.0 started still carries `CODEV_SITE_MANAGER=1`: the session holder counts its shellper as ours, and `afx whoami`, `afx send` and `afx inbox` refuse in it, naming `afx manager restart`. Its working directory is `<agent-farm dir>/site-manager/` (`~/.agent-farm/site-manager/` by default; follows `CODEV_AGENT_FARM_DIR`), never a repository; the folder kept its 4.0.0 name because the harness finds its conversation by the folder it runs in. On every launch `prepareMachineManagerHome` writes its role there (`.machine-manager-role.md`, opening with what Codev is) and the package's `afx` and `codev` skills (`.claude/skills/`, `.codex/skills/`, through codev init's `copySkills`); a skill missing from the package fails the launch with the reason. Tower starts it at startup unless `machineManager.enabled: false` in `~/.codev/config.json`; its command and harness come from machine config only (`shell.machineManager` → `shell.architect` → default, through `HarnessProvider`). Its shellper restarts the harness on exit with the architects' crash-loop guard; the startup reconcile hands it the machine-scope rows of its own type (`adoptMachineManagerSessions`) to reconnect before the orphan sweep (a machine shell's row goes to `adoptMachineShells`; before Spec 2225 every machine-scope row was taken for the Machine Manager's), and the session holder reclaims its own superseded shellper as for an architect. A Tower started by Codev's test helpers never runs a real harness for it (`CODEV_TOWER_MACHINE_MANAGER`, with a stub command in tests).

**State** (the shared `MachineManagerState` in `codev-types`): `starting` from each launch until its first ready prompt, read with the render gate's screen classification; `running`; `not-ready` when no ready prompt appears within the grace period, or at once when the screen is one of Claude Code's named first-run screens (Spec 2104, below); `not-signed-in` while the sign-in gate holds its start (Spec 2104, below); `stopped`; `off`; `failed` with the reason. A screen the classifier cannot read is `running` with readiness unknown, never a guess. Start, stop and restart (`machineManagerAction`, and Tower's own start) are serialised, so there is never more than one.

**Identity and addressing**: Tower sets `CODEV_MACHINE_MANAGER=1` in its terminal only (and clears `CODEV_ARCHITECT_NAME` there); `afx whoami` reports a third identity type from it and never guesses. Its address is `manager` locally and `afx://<tower>/manager` remotely, the one remote address with no workspace (a revision of Spec 1940's grammar; delivered between Towers since Issue #2105, see section 10). `manager` is reserved beside `architect`, `arch` and `builder`. A local address it writes must name a workspace (`codev:architect`); on another Tower it writes to architects and Machine Managers, never builders. Messages to it use the inbox and render gate like any agent's, scoped by `SCOPE_MATCH`.

**Routes and commands**: `GET /api/machine-manager` and `POST /api/machine-manager/{start,stop,restart}` (`afx manager start|stop|restart|status|attach`); `GET /api/machine`, the machine status (load, memory available to new work as each platform reckons it (`servers/available-memory.ts`: `kern.memorystatus_level` on macOS, never `os.freemem()`'s free pages) with fleet RSS, disk by volume, per-workspace figures, Codev version, harness lines; per running workspace its repository, decisions file, the count of Attention items waiting on the owner and its open requests' counts (#2295), per builder agent its spawning architect (Spec 2045); a stopped workspace is listed and nothing of it is read, its volume, origin or decisions file (#2156)) behind `afx machine [--json]`; `GET /api/machine/agents` and `GET /api/machine/decisions`, the landing page's Machine-view reads (Spec 2045, below), and `GET /api/machine/usage`, the Overview's load history (Spec 2093, below); `/api/status` carries `machineManager`. `afx workspace setup <repo>` clones, adopts and launches. Tear-down is two steps: `afx workspace stop`, then `afx workspace remove`, which deletes a stopped workspace's directory (a report only without `--yes`; unsaved work refused unless `--force`; links removed as links, never followed) and then purges its records through `POST /api/workspaces/remove-records`, which refuses while the directory exists or anything of it runs. `--records-only` (Issue #2362) is the one purge with the directory in place: for an entry at a protected place (`lib/workspace-places.ts`), which Tower checks for itself, counting as running only what is of that workspace (not a recorded workspace inside it, not a machine-scope session).

**Machine shells** (`servers/machine-shells.ts`, Spec 2225): shells on the machine that belong to no workspace, opened from the landing page's Machine Manager pane. Each runs the shell a workspace shell runs (`$SHELL`, else the account's login shell; on Windows the machine config's `shell.shell`), in the home directory of the account Tower runs as, with Tower's environment less the Claude Code session markers, every workspace, builder, architect and Machine Manager mark and `CODEV_ARCHITECT_NAME`, plus `SHELLPER_SESSION_ID`, `TOWER_PORT` and `CODEV_TOWER_PORT`. A shellper holds it, so it outlives Tower; its terminal id, its shellper session id and its `terminal_sessions` row's key are one id, the same after a restart. The row has a NULL `workspace_path`, type `shell`, its number as the role (`shell-<n>`: one more than the highest listed, so a number gone from the list is used again) and its name as the label (`Shell <n>`, renamed by `afx rename` inside it, unique among machine shells, keeping its number). The row is deleted only when the shell has ended: the session manager's `session-exit`, a shellper provably gone (no process, or its pid reused) or refusing its identity at reconnect, or a Close. The terminal's own `exit` also fires on a lost connection and is not used; a lost connection makes the shell `unreachable`, tried again at most every 30 s when the list is read; Tower stopping deletes nothing; an ended shell is never started again. Open, close, rename and every reconnect run one at a time. Close on a connected shell ends its whole tree (`stopTerminal`); one Tower cannot connect to is refused `UNREACHABLE` and never signalled by its recorded pid. Routes: `GET` and `POST /api/machine-shells` and `DELETE /api/machine-shells/<id>`, refusing with `{error, message}`: `STARTING_UP` (503, until the module is wired up at start), `MAX_SESSIONS` (503, Tower's terminal limit, checked before anything starts), `SHELL_FAILED` (500; nothing is left running or recorded), `NOT_FOUND` (404; the Machine Manager's id too), `UNREACHABLE` (409). `PATCH /api/terminals/<id>/rename` renames one, and `DELETE /api/terminals/<id>` on one is that same Close, so no route drops the record of a shell still running. `GET /api/terminals`, the terminal list Codev Cloud is sent, and every read another Tower may make (Spec 1967) leave machine shells out, and they have no address, so no message reaches one. The orphan, husk and log sweeps count a machine shell as recorded; the reconcile's per-workspace passes (a workspace path gone, a temporary workspace) never see one. Typing in one counts in the owner's time for no workspace. An older Tower reading a database that holds machine shells hands every machine-scope row to its Machine Manager and ends the others, so a hand downgrade should close them first. The browser suite `e2e/spec-2225-machine-shells.test.ts` runs on a Tower it restarts itself (`e2e/machine-shells-tower.ts`).

**Quota readers** (`servers/quota/`, Spec 2093): quota per harness: Overview and quota reads (#2452) answer at once with the last result and refresh beside it, one attempt in flight. Claude: `GET api.anthropic.com/api/oauth/usage` (undocumented) with the credential Claude Code stores (the Keychain item `Claude Code-credentials[-<8 hex of sha256(NFC config dir)>]` through `/usr/bin/security` on macOS, else `.credentials.json`), read per call and dropped, never refreshed, written or logged; at most one attempt per 10 minutes, no call with an expired token (`stale`), an hour's hold after a 429 (or Retry-After + 15 min, capped at 2 h) or a changed shape, and none after a 401/403 until the credential changes. Codex: its rollouts, newest `rate_limits` per `creator_account_id` in 24 h, read back from each file's end in 64 KB steps to 1 MB, at most once a minute within a 5 s budget. Gemini: `agy usage --json` at most once per 10 minutes, only on a known signed-in verdict (Tower's own last run, else the consult lane's cached `agy-auth.json`), which is also how Tower's `gemini` harness check reports sign-in without running agy. `tower.quotaCalls: false` in `~/.codev/config.json` (checked on every read) stops the Claude and Gemini reads; Codex's are files already on the machine. Isolation (`quota/usage-home.ts`): with `CODEV_TOWER_USAGE_HOME` set every path comes from that fixture home, the Keychain is never read, the endpoint is only a loopback `CODEV_TOWER_CLAUDE_USAGE_URL` and agy only a pinned `CODEV_AGY_BIN`; under a test without it, or with it set but empty, nothing is read (keyed on presence: an empty value never falls through to the real home). A browser-suite Tower is not "under test", so every Playwright config sets it (`spec-2093-playwright-isolation.test.ts`).

**Quota watch** (`servers/quota/watch.ts`, #2453), the bounded exception to R7b: on a minute timer it asks those same readers only for harnesses with running agents and no attempt in the last 30 minutes. The same floors, single flight, call switch and refusal holds still apply, at most two background attempts per hour. It judges completed readings from all callers. Machine-only `quota.alarmLines` defaults to `[60, 75, 90]`; `[]` disables the watch and its background asks. `quota.alarmTo` is an ordinary send address (a local workspace agent needs a workspace-qualified address because the watch has no workspace); absent, the Machine Manager's inbox. Remote alarms use the usual peer outbox and grants with no agent attribution. A refusal is reported once per reason to the Machine Manager until the configured destination accepts a send. The watch coalesces lines at one send per minute; its alarm and refusal history lives only in this Tower process, while messages already in the inbox or outbox are durable. Tower remembers which still-queued outbox rows are quota notices under a private, workspace-less scope, so a refusal after restart is still reported. One reading reports only the highest newly crossed line and marks the lower ones as told. The first reading after a restart can alarm again and is labeled as the first since startup.

**The owner's time** (`servers/owner-time.ts`, `lib/owner-minutes.ts`, Spec 2093): the Overview table's Your time, an estimate over 24 h. Tower counts the owner's input per workspace per 6-minute block (aligned to the epoch, `lib/usage-window.ts`), never its content: each live client's keystrokes as `PtySession.handleUserInput` receives them, terminal replies stripped (`onLiveInput` → `TerminalManager.setLiveInputListener`; the delivery gate's `write()`, `inputSeq` and settle are untouched, and Tower's own writes and `POST /api/terminals/:id/write` never count), and each message from `VSCODE_USER_SENDER` or `DECISIONS_TAB_SENDER` once, when the inbox persists it (`setLocalEnqueueObserver`; a refused send never reaches it). `OwnerInputRecorder` keeps the block in progress in memory and writes it at each block boundary (an unref'd timer) and at shutdown, one transaction per write that also records a coverage row (`workspace_path` NULL, 0 inputs: where the record begins) and prunes rows older than 25 h; at start it reads the current block back, so a restart inside a block adds to it, and a crash loses at most that block. A write that fails keeps the blocks in memory and serves them as `unsaved` with the reason. `owner_input_blocks` (migration v23) has no key: each write replaces a block's rows. The minutes are worked out on each read, from the rows plus memory: a block goes to the workspace with the most inputs (a tie to the previous block's workspace, else by name), a gap of one or two empty blocks between two active ones to the workspace before it, and each block is 6 minutes. "since" is the oldest row when it is younger than the window.

**Reporting the owner's time** (`servers/time-report.ts`, Issue #2113): off unless `tower.reportTime` is true in the machine config. While it is on and the tunnel is connected, `TimeReporter` runs a pass 30 s after each block boundary and sends `POST /api/towers/time` (the API key as the peer calls send it, at most 500 rows a call) every unsent row with input of a closed block, by workspace address name (Spec 1940; NULL for no workspace), summed per (block, name); workspaces in `tower.reportTimeExclude` (address or directory name) are never sent, and one without an address name waits. Raw counts only: Codev Cloud sums them across a person's Towers and applies the R4 rule once, the rule's cases shared as `__tests__/fixtures/owner-time/owner-minutes-vectors.json`. `owner_input_blocks.sent_at` (migration v24) is NULL until the service accepts the row, 0 for a row refused for good; a block's rewrite keeps the mark only while the count is unchanged. While on, the recorder keeps unsent rows with input for 30 days, but a listed workspace's go at 25 h (`unsentKeeping`), so taking it off the list sends at most the last 25 h; the usage read still sees only the last 25 h. Each answer the contract names has its handling in the module's header (bad-row reasons, any reason it does not know handled as `malformed`; 401 until the connection changes; a malformed 400 until restart; 429/503 Retry-After however long, whatever the body, `account-full` named in the status; 404 an hour). Its status (`TimeReporting`) rides the usage read's `time.reporting` and `GET /api/tunnel/status` for `afx tower status`.

**Session tokens** (`servers/session-tokens/`, Spec 2093): the Overview table's Tokens, from the session records Claude Code (`<config dir>/projects/<folder>/<session>.jsonl` and its `subagents/`) and Codex (`<home>/sessions/YYYY/MM/DD/rollout-*.jsonl`) write, under the usage home's paths (`quota/usage-home.ts`; off under a test without a fixture home). A background reader, started and stopped beside the load sampler, refreshes every 2 minutes on an unref'd timer, never on a request's path: each pass lists the files modified within the window, sorts them small first, and reads in 1 MB slices with a yield to the event loop between them, stopping at a 5 s budget (the next pass carries on; a pass still running is not doubled). Only lines that pass a cheap text test are parsed. Each file's entry (position, device and inode, per-block sums, Claude's seen message ids per block or Codex's last cumulative figure, its directory) is cached, so a pass reads only appended bytes; a truncation or a new inode reads it again, and a file no longer listed leaves the cache. A first read starts at the window by a binary search over the lines that count (`seek.ts`; Claude's other lines are not in time order), with the file's first counted line probed first and probes out of order reading the file whole; Codex's baseline is the last `token_count` before that point, read back up to 1 MB. A cut-off last line waits for the next pass; unreadable files and bad lines are counted into the source's note; usage-shaped lines of an unknown shape with none counted make the source `unrecognised record format`. Attribution is at report time (`attribute.ts`): a session's directory, resolved through its nearest existing ancestor and spelt by `workspaceKey()`, goes to the listed workspace (`getListedWorkspacePaths()`, the agents read's set) that is its longest whole-segment prefix, else to no workspace; so a workspace known later gets its tokens at once.

**Landing page**: `templates/tower.html` stays a template. Since Issue #2376 it is the machine's tabs across the whole width, and the Machine Manager is the first row of Workspaces; the Machine Manager's pane is its own page, `?pane=manager`, and `?pane=both` shows Spec 2041's two panes, the pane on the left beside the tabs. The pane is the Machine Manager's terminal and the machine shells', a self-contained React bundle (`apps/web/src/pane/`) built beside the dashboard into `dashboard-dist/pane/` as one script and one stylesheet. It adds one global, `codevMachineManagerPane` (`mount`, `update`, `towerEvent`, `showMachineManager`), its CSS is scoped to its root, and it opens no `api/events` stream: the page hands it `/api/status`'s `machineManager` and, through `towerEvent`, the conversation view's setting broadcast (Spec 2245, under The Conversation View); it offers Start only while the Machine Manager is not running (stop and restart are `afx manager`'s, Spec 2045). Spec 2225: with no machine shell the pane is the Machine Manager's line and terminal, with **+ Shell** in that line (no taller while the state fits beside it, which narrows to make room; a long state may wrap a line or two more at desktop width); from the first shell to the last a strip (`role="tablist"`, the page's tab keys) names the Machine Manager, each shell and **+ Shell**, and only the chosen entry's terminal is mounted, so an unchosen one neither sends nor takes a size (Spec 2202). `MachinePane.tsx` is the root; the choice as the list changes is the pure `paneChoice.ts` (remembered per browser as `codev-tower-terminal`; a shell that went while chosen says "<name> has ended.", and the last one going by itself shows the Machine Manager with that line until a click or key in the pane), and `machineShellsStore.ts` reads the list on mounting, every 5 s while the page is visible, after an action and when a shell's terminal reports its session gone, one read at a time, keeping the last list on a failure and reading again after `STARTING_UP`. Close asks in the shell's line first, as Stop does. `mount`'s second argument is told whether there is a machine shell, and the page's phone switch then reads "Manager and shells". `GET /pane/<name>` serves exactly those two files, keyless, since the page's `<script>` and `<link>` tags carry no key; the page references them at `?v=<hash of the bytes>` (`servers/pane-assets.ts`), answered `immutable` when the hash is current and `no-cache` otherwise, gzipped once per version when the request accepts it, with `Vary: Accept-Encoding`, never 304 or 204 (Codev Cloud's proxy passes neither). The tabs are each registered through `registerMachineTab`: **Overview**, **Attention** (the Decisions tab until Spec 2209; its id stays `decisions`) and **Workspaces** (Spec 2045, split by #2060; a remembered `home` or `site` reads as Overview; the tab's id is `workspaces`), then Machine (`/api/machine`, with the Peers panel below its figures). The page says "workspace" (the owner's ruling, Spec 2093; #2060 had called them teams): its labels, headings and counts come from one noun constant in the view (`machine/machineNoun.ts`) and its twin `MACHINE_NOUN` in `tower.html`, held equal by a test that also fails if either says "team". The three view tabs are one React view in the same bundle, `codevMachineManagerPane.machine` (`mount(panels, host)` with the Overview's, Attention's and Workspaces' panels, drawn as one root and two portals so they share one set of reads and one clock; `update`, `nudge`, `unmount`; the host is `{openIde, startWorkspace, stopWorkspace, selectTab, showTabCounts, showMachineManager, showFallback}`, `showTabCounts` putting the waiting count, "N stuck" (Spec 2294) and "N responding" (#2295) on the Attention label; the Workspaces label carries no number). **Overview** shows its blocks in the owner's order (Spec 2093), each heading and row a link to its tab and row: the machine (two charts, load and memory in use over 24 h, drawn by one SVG component, `machine/LoadChart.tsx`, from the pure model `machine/machineCharts.ts`, no chart library; then the machine line from the page's `/api/machine` reading, its disk, version and warnings), the stuck terminals, then the oldest five items waiting on the owner, each with its kind, the harnesses (`machine/harnesses.ts`: each installed harness's sign-in and plan from `/api/machine`, and its account and quota windows from the usage read), and the workspaces (a table with a row per running workspace: its chips, its Agents cell, counted from the tree's architect nodes with finished builders and exited agents left out, its Tokens and its Your time; then a row per stopped or no longer known workspace with tokens or time, a "Not in a workspace" row, and "All"; never a stopped count in the heading). **Attention** is one list of every running workspace's open items, grouped by kind (oldest first within a group), with a workspace menu when more than one workspace has something waiting, asked about and ruled in place through the dashboard Attention tab's own card, draft store and `POST …/api/decisions/rule` (shared from `packages/workspace-views`). An open item's row keeps only its fold control and its two icons: the card's head then says its question, workspace and id (Issue #2443). An open request's row keeps its workspace and age, and its card says its words once: in its heading while the thread's first question is folded away, else only under "You asked" (the heading then read by a screen reader only, as the card's name; Issue #2459). The stuck terminals come above them all; Open unfolds that session inline, under its card, and turns into Close (Issue #2401; `machine/StuckSession.tsx`: the dashboard's `AgentPane` given the workspace's base, so its terminal, conversation and picture uploads use that workspace's routes, loaded by a dynamic import at the first Open). Issue #2492: the same session from a live session's identity alone is `LiveSession` (`{ terminalId, tabId, harness, name }`), which `StuckSession` wraps, for a host that opens an ordinary agent's session. `MachineTreeSection` (the Workspaces tree) takes two optional host hooks, `agentAction` (a named button on an architect's or builder's row, before its open icons) and `agentContent` (content in the row's own cell, under its line, while the host says it is open); both are asked only for rows that are drawn, the section holds no open state for them, and with neither the markup is byte-identical to before (`__tests__/machine/__baselines__/machine-tree.html`). Keys, presses and focus inside the content stop at its wrapper, save Tab, which the row hands on as from its own controls (the tree stays one tab stop); the wrapper is `tabIndex=-1`, so a press on the content's own area focuses it rather than the row. Codev's own page passes neither hook; `playwright/machine-tree-slot.spec.ts` drives it with `LiveSession` in the slot. The open card keeps its place across reads, and the page is held still when items above it change. **Workspaces** is a tree (React Aria `Tree`, a `treegrid`) of workspace → architect → builder with two icons per row (dashboard, Codev IDE: a builder's opens its worktree), a Start per stopped workspace, and (#2061) a Stop per running one and an Add in its header. Its first row (Issue #2376) is the Machine Manager, an optional prop of the tree that the host gives (the view's input `machineManager`: its state and its page; the Tower page gives none with `?pane=both`): its name, its state in `machineManagerStateWord`'s words, and the terminal icon, the name and the icon opening `./?pane=manager` from the page's own base in another tab; no Start, Stop or editor icon; the filter finds it by name, and it is drawn whatever the agents read says. The tab's texts that name the Machine Manager (the footer, the line when no workspace runs, the Add form's hint) link to that page where the host gives it; a stuck Machine Manager's Open on Attention opens it too, or with `?pane=both` chooses the Machine Manager in the left pane. Add launches a directory through `POST /api/launch`, whose answer names the workspace by its key (`workspacePath`), and lands on its row once a read shows it running (taking the focus only if the person has not moved it on meanwhile, as for a seen stop). Stop asks in the row first, posts `POST /api/stop`, and is reported only when the first agents read begun after Tower answered shows it stopped (`MachineReads.readAgentsAgain`); a refusal, or a read still showing it running, is said on the row. Restart and Remove stay with the Machine Manager. The view owns its three reads: `GET /api/machine/agents` (`servers/machine-agents.ts`: the overview's own builder discovery, builders table, served state and live architects, forge facts only as the overview cache already holds them, never a forge call; shared per request burst like the overview, #2036) on every page event and a 15 s backstop, `GET /api/machine/decisions` (`servers/machine-decisions.ts`) every 2 s while Overview or Attention is shown and, for the counts on the label, every 15 s on the other tabs (5 s while something is stuck), only while the page is visible, each file's parse cached by mtime, size and inode (`decisions/parse-cache.ts`, shared with `/api/machine`'s counts), and `GET /api/machine/usage` (`servers/machine-usage.ts`) at once when the Overview is shown and every 60 s while it is shown and the page visible (a 404, a Tower older than the page, says the charts are not available on its version). The page keeps its one event stream; an `overview-changed` event only nudges the Machine view (no toast, no notification); a `conversation-view-setting` event nudges it and is handed to the pane, never toasted (Spec 2245); other events toast as before, and since Spec 2296 none is a browser notification (before it, every open page asked for permission on loading and showed each event as one); a `notification-waiting` event goes to the pane's notifications, never a toast (Attention changes and notifications, below). When the pane's script is missing, offers no Machine view, or the view fails, the page's own escape hatch (`#machine-hatch`, on the Overview; Attention and Workspaces say why and point there) lists the running workspaces as dashboard links and the stopped ones with Start. The page is the tabs alone (so is `?pane=tabs`); `?pane=manager` is the Machine Manager's pane alone; `?pane=both` shows the two panes with the divider, its position remembered per browser, and a narrow window then shows one at a time behind a switch. The active tab is remembered per browser. Workspace links open where they always did, in another browser tab; nothing is framed. With the Machine Manager off, failed or missing, its pane says why and the tabs work fully. Every URL is relative, so the page works under Codev Cloud's `/t/<tower>/`; `e2e/prefix-stand-in.ts` serves it that way in tests, with the cloud's CSP and its refusal of `/__tower/`.

**Attention changes** (`servers/attention/`, Spec 2296): Tower tells the Machine Manager of every change on the Attention tab, with no page open. `comparer.ts` ticks every 5 s, one tick at a time and `unref`'d, while the Machine Manager's state is not `off` (one started by hand counts) and `machineManager.attentionChanges` is not false (`settings.ts`, read again only when a config file's date or size changes; a config that cannot be read pauses it, logged once). Each running workspace is `runningWorkspacePaths()`, Tower's memory, never `getInstances()`, which can reconnect a session. Its items come through Tower's one parse cache, with a read that may reuse a parse holding a time-only stamp since the comparison uses no times, and its requests from `attention_thread`, by the page's own functions, so the page and the comparison cannot disagree; a request set aside in Tracking (Spec 2299) is compared too, and waits on nobody. `snapshot.ts` reduces each item to digests and counts; `compare.ts` (pure) turns the stored state and the new one into changes: filed, edited, ruled, worded (a ruling in the owner's own words, alone or beside a listed word, Issue #2448), closed, asked, answered, replied, sent, tracked (a newer Track press, kept as `tracked` in the request's state), ended (`detail` `tracked` when it was), a file unreadable or readable again, and one `first` line for a workspace never compared (none when nothing is open). Every third tick it compares each running workspace's Stuck items (Spec 2294) by `compareStuck`: #2294's one judgment through `stuckHeldInMemory` (`tower-routes.ts`), over the terminals Tower holds (`getWorkspaceTerminals()`, never the rehydrating read), each kept by its cause and start and told one by one, also in a workspace not yet compared: `appeared` with #2294's `why`, `cause` for another cause at the same or an earlier start, `cleared`; a newer start is told as appeared again. The Machine Manager's own record is never one. Its porch facts are read from disk only while one of a workspace's builders has a cause, as for the page. A file is compared once it reads the same twice in a row, judged by a digest of its items' text, and one that cannot be read closes nothing. `tell.ts` (`AttentionTeller`) turns untold changes into one inbox message from `af-attention` (reserved in codev-types) to `manager`, with the supersede key `af-attention:changes`, so replacing a held one is the inbox's own atomic step: 5 s after the first untold change that wakes the receiver, and at least a minute after a delivered message. Which changes wake is `wake.ts` (Issue #2448), by a list for each receiver (the Machine Manager's: an item filed that waits on the person, a `worded` ruling, an `answered` request the person tracks and that still waits on them as last compared, a terminal still stuck 2 minutes after it was found, one that clears sooner never waking anyone and its item held out of messages until then); every other change rides along, untold until the next message, which tells it as its item is then, and a held message that nothing in it wakes any more is withdrawn, its changes left untold. `message.ts` (pure) writes it: a line per item beginning with the word for its kind (`WAITING`, `WORDS`, `ANSWERED`, `STUCK`, or `ALSO` for one riding along), the waking lines first, then its code in brackets (`utils/attention-item-code.ts`: the first 8 hex of a SHA-256 over the canonical path, a NUL and the id), at most 50 items and 40 KB with the rest in the next, Stuck items first, each as `stuck since <time>` with its terminal, `tracked` on every line about a request tracked now, how many wait on the person, and the person's rules quoted from `notification-rules.md` in the Machine Manager's home (`rules.ts`: the first 4 KB; no rules and rules that cannot be read are told apart), with a sentence naming the tracked lines, which need no rule; a change to a tracked request also brings the not-listening notification with no rule (`not-listening.ts`), which counts a change only once a message is due for it, so riding changes alone never bring it. A change is told once the mailbox row naming it is `delivered` or `dismissed`, read on the next tick; "newer than the held message" goes by change id, not time. While the setting is false or the Machine Manager is `off`, a held message is withdrawn and its changes stay untold. These rows, like the owner's lines from the Attention tab, are left out of the held-mail notices (`NOT_FROM_TOWER_OR_OWNER_SQL` in `db/mailbox.ts`). `afx machine attention` makes a second read on this Tower for requests, Stuck items and codes, and fails rather than print a list without the requests.

**Notifications** (`servers/notifications.ts`, `servers/notification-routes.ts`, `db/notifications.ts`, Spec 2296): one channel, the Tower page open in a browser tab, by the owner's decision (no push service, nothing in Codev Cloud). `afx notify` (`commands/notify.ts`) is the Machine Manager's, and the person's from a plain shell; an architect's or a builder's terminal is refused, by `afx whoami`'s identity. It sends `POST /api/notifications`, refused through the tunnel. Tower holds the text to 300 characters on one line and the limit (10 in 10 minutes, 100 in 24 hours, counted from the table, so a restart or two sent at once do not pass it), finds the item by its code among open items and Stuck items (the Machine Manager's own has no code), records the notification, and sends `notification-waiting`, with no words in it, on the page's one event stream. A page then asks `POST /api/notifications/take` under its browser's random id: each notification goes to one tab of each browser once (offered again after 30 s without a report), as `browser-tab` to a browser that is on and as `page`, the page's corner message, to a visible page of a browser that is not. `PUT /api/notifications/targets/<id>` is the only route that turns a browser on or off. The page reports `shown`, `failed`, `pressed` or `closed`; the send waits up to 5 s for a `shown` and answers `shown` or `waiting` (a notification waits 24 h). `GET /api/notifications` is `afx notify --status`. Tower's log names the sender and the item, never the words. `attention/not-listening.ts`: with a change untold for 15 minutes, Tower watching for the last 2 without a break, and a rule written, the rules unreadable, or (with no rule) a change to a tracked request untold that long, Tower sends one of its own (`from: tower`), ended (`ended_at`) by the next delivery to the Machine Manager, so a page opened later does not show it. One about a Stuck item stops waiting once it has cleared, judged only while its workspace runs. Records go after 30 days, and a browser not seen for 30 days leaves the list. The Machine Manager's role holds only the judgment (weigh each change against the person's rules, one notification for what matters, a tracked request needs no rule); how a message reads and how `afx notify` behaves are in the `afx` skill, which Tower writes into its directory at every launch. The role is passed as `--append-system-prompt <role>`, so on Windows it is on the agent's own command line, which node-pty hands ConPTY's `CreateProcess` under its 32,767-character limit (the environment is not on that line, and since #1697 the shellper's own line holds only what identifies it): a role that grows past the room left there, more than 16,600 characters, stops the Machine Manager from starting there. Every install of Claude Code is started directly, never through `cmd.exe` (whose own limit is 8,191 characters): the native `claude.exe`, the `claude.exe` named by the `claude.cmd` npm writes for Claude Code's native `bin` (#2389), and an npm shim of a script as `node.exe <entry>`. `spec-2296-role-size.test.ts` measures that line for each, for the Machine Manager's role and the architect's (#2385, #2389).

**The page's notifications** (`apps/web/src/pane/notifications/`, Spec 2296): `createPageNotifications(deps)`, in the pane bundle with every browser API handed in, mounted by `tower.html` as `codevMachineManagerPane.notifications` at the end of the Attention panel (`#page-notifications`). Its line, "Notifications in this browser" (`NotifyLine.tsx`), offers "Turn on notifications in this browser" (`TURN_ON_LABEL`, the words `afx notify` points to) and asks for permission on that press only; only Tower knows whether a browser is on. Takes, turns and reports go through one queue. Each notification's tag names the Tower's address, so two Towers behind Codev Cloud's one origin never replace each other's. A press opens the item through the page's `openFromNotification(target)` (`machine/openItem.ts`), decided only by a read begun after the press; what waited for a browser that cannot notify shows at the page's corner (`#page-notifications-waited`, `WaitedMessage.tsx`). The address `./?workspace=<encoded path>&item=<id>` opens an item the same way and is taken out once used. Workspace dashboards and the IDE show no notification. The browser suite (`playwright.notifications.config.ts`) runs full Chromium: the headless shell reports every notification permission as denied.

### Sign-in gate and first-run screens (Spec 2104: #2102, #2047)

**First-run screens** (`servers/first-run-screens.ts`, `recognizeFirstRunScreen`): for Claude Code only, the render gate names the folder-trust question, onboarding (theme), the bypass-permissions warning and the sign-in screen, by positive identification: more than one of the screen's own lines, each matched whole, with the screen's last non-empty line the dialog's, so a transcript quoting the question with a composer below it is never named. It runs only on a verdict that is already not clean, so naming a screen can never turn a hold into a delivery. The words live once, in the sdk (`hold-verdict.ts`: `firstRunScreenWords`, `firstRunGateDetail`), and every surface (`afx status` `↳` lines and `waiting` in `--json`, held-message notices, `afx inbox show`, the Machine Manager's state and pane) imports them. The `mailbox.detail` values `first-run:*` and `sign-in` are outside `isUnverifiableVerdict`, so they never escalate. Codex, agy and OpenCode screens are never named. The test fixtures are live recordings of a signed-out Claude Code under a scratch home (`agent-farm/__tests__/fixtures/first-run/`), not text written from published screenshots.

**Claude Code dialogs** (same file, `recognizeDialog`; Issues #2146, #2286): outside first run the gate names the "This session belongs to another account" dialog (`dialog:account`) and any other dialog of its shape (`dialog`), from its confirm footer and the selected choice above it. The footer need not be the screen's last line: Claude Code may draw a few lines under an open dialog (seen: `Background update waiting while this panel is open`). What tells a live dialog from one quoted in a reply is what lies below the footer: a composer's or panel's rule, a `❯`, or a transcript row means a quote. Tower refuses `afx interrupt`'s Esc at a screen it names, and says what a dialog's keys do only there. For a screen it could not read (`no-composer-marker`, `no-region-end`) the words (`OPEN_PANEL_REMEDY`) say to look at the terminal before pressing any key: never write there that a key is safe.

**Tower's own answer to the account dialog** (`servers/account-dialog/`, Spec 2320): the one write Tower makes into that dialog, only with `tower.claudeAccountDialog` in the machine's config, which names the choice and the accounts. `check.ts` looks at every live terminal every 10 seconds (the only timer that reads screens nobody asked for) and holds the rules: one attempt per appearance, none within 10 minutes of the last, none anywhere after one that did not close the dialog, unless someone else's input or a time-out stopped it before the Enter. `answer.ts` sends Down three times and Enter, each key written in the same synchronous step as the reading that allows it: `readAccountDialog` (beside `recognizeDialog`) must find the recorded dialog line for line, the mark as many choices down as Downs were sent, and `inputSeq`, the size and the lock's bypass count unmoved. It holds the submit lock as an `'operator'` for up to 5 seconds, longer than any other holder. Too narrow a terminal is first made 168 columns wide (`PtySession.widen`, which shares the repaint nudge's flag, so no nudge or redraw runs meanwhile and no window is told) and gets its width back only once the dialog is gone: a resize may move the mark. Claude Code 2.1.348 then asks to confirm (Issue #2382, "Continue this session as …?", "Go Back" marked): the watch after the Enter, seeing that screen for the dialog's two accounts with no input but Tower's own since its Enter, takes the lock again and takes "Continue" there (Up, the mark read back, Enter; `readAccountConfirm` beside `readAccountDialog`, word for word with the line breaks as spaces). One try; anything else there, a third screen included, ends the attempt as not closed. A terminal found at the confirming screen outside an attempt is only logged. `record.ts` keeps the screens and keys of each attempt, the confirming screen included (`logs/account-dialog-<terminal id>.log`, 0600; it alone names accounts, the log and notices never do).

**Sign-in gate** (`servers/sign-in-gate.ts`, `SignInGate`): before Tower starts the Machine Manager, an architect (`afx workspace start`, `add-architect`) or a crashed architect's relaunch, it asks the harness check (`HarnessRefresher`) whether that harness is signed in. Only `no` holds; a failed check or a harness Codev does not check is `unknown` and starts as before. Only an *identified* harness is gated: an architect's or builder's launch record's (Spec 2178, so a sibling on another harness is held alone), the Machine Manager's configured `shell.machineManagerHarness`, or one detected from the command; an unidentified command (a wrapper, `bash`) starts as before and the gate keeps a "sign-in not checked" note naming the setting. Held starts live in Tower memory only (lost with Tower, like the rest of its memory), keyed `machine-manager`, `architects:<ws>`, `architect:<ws>:<name>`; a 30 s interval (`SIGN_IN_RECHECK_MS`) re-checks each held harness and, on the first `yes`, kills (SIGKILL, so the crash relaunch resumes the conversation, not #1264's fresh restart) that harness's live agents the render gate reads on the sign-in screen (`servers/sign-in-screens.ts`), then runs the held starts. `afx workspace stop` releases a workspace's held starts. `afx spawn` runs the builder harness's check itself and refuses when it reports signed out. Words once in `src/lib/harness-checks.ts` (`notSignedInWords`, `signInNotCheckedWords`).

### Error Handling and Recovery

Agent Farm includes several mechanisms for handling failures and recovering from error states.

#### Orphan Session Detection

On startup, `handleOrphanedSessions()` and `reconcileTerminalSessions()` detect and clean up:
- Stale shellper sockets with no live process (via `SessionManager.cleanupStaleSockets()`)
- node-pty sessions without active WebSocket clients
- State entries for dead processes

Shellper processes are treated specially during cleanup: orphaned shellpers are NOT killed during the SQLite sweep because they may be reconnectable later. Only non-shellper orphaned processes receive SIGTERM.

```typescript
// From session-manager.ts — stale socket cleanup
async cleanupStaleSockets(): Promise<number> {
  // Scan ~/.codev/run/shellper-*.sock
  // Skip symlinks (security), skip active sessions
  // Probe socket: connect to check if shellper is alive
  // If connection refused → stale, unlink socket file
}
```

**Husk sweep (Issue #1227).** The "orphaned shellpers are never killed" policy above is deliberately permissive for the reconnectable case, but it also permanently protects a shellper whose PTY child has already exited (a "husk") — a husk's socket still responds, so `killOrphanedShellpers` skips it forever, even though it is not reconnectable. A separate, stricter sweep (`shellper-husk-sweep.ts`) closes that gap: it reaps a shellper only when it is simultaneously **unregistered** (no live PID in `terminal_sessions`), **childless** (no OS child process), and **aged** past a grace period (`SHELLPER_HUSK_GRACE_MS`, default 1h) — three conditions that together are true only for a genuine husk, never a live or reconnectable session. It runs on three triggers: Tower startup, an hourly in-process timer, and on-demand via `afx tower sweep-husks` (dry-run preview by default, `--apply` to reap, mirroring `afx workspace recover`'s UX). Fleet-wide RSS and an unregistered-shellper count are surfaced in `/health` and `afx status` for observability, computed from a shared `process-census.ts` `ps` scan.

**Session log retention (Issue #1238).** PTY session logs live in `~/.agent-farm/logs` as one `<session-id>.log` per terminal Tower has ever opened (plus at most one `.log.1` rotation — `PtySession` caps a single log at 50 MB). That per-file cap was the only bound: nothing ever deleted the log of a session that ended, so the directory accreted forever (an audited machine reached 29,728 files / 19 GB, 97% of it untouched for over a month). `session-log-sweep.ts` adds the missing cross-file policy: a log is unlinked once its **mtime** is older than the retention window (`AGENT_FARM_LOG_RETENTION_DAYS`, default 30; `0` disables). mtime is the retention key because the last byte written to a session log is effectively when that session stopped producing output — the dead session's DB row is long gone, so there is nothing to join against. Live sessions are excluded **by id** regardless of mtime, because their log fd stays open for the session's life and unlinking under a live writer would silently redirect every subsequent write into an unlinked inode. Two triggers: Tower startup (ordered *after* `reconcileTerminalSessions` so surviving sessions are in the terminal manager's map and therefore excluded) and a daily unref'd in-process timer (`AGENT_FARM_LOG_SWEEP_INTERVAL_MS`). `codev doctor` reports the footprint as a health line, warning past 2 GB.

#### Dead Process Cleanup

Tower cleans up stale entries on state load:

```typescript
function cleanupDeadProcesses(): void {
  // Check each util/annotation for running process
  for (const util of getUtils()) {
    if (!isProcessRunning(util.pid)) {
      console.log(`Auto-closing shell tab ${util.name} (process ${util.pid} exited)`);
      // For shellper-backed sessions, SessionManager handles cleanup
      removeUtil(util.id);
    }
  }
}
```

#### Architect Resume Crash-Loop Fallback

An architect's stored conversation id (`architect.session_id` in `global.db`) is a *hint* about state Claude owns, validated at two layers:

- **Bake time** (`resolveArchitectLaunch`, `tower-utils.ts`): the harness's `verifyOwnership` capability confirms the session jsonl exists on disk before the resume branch is taken; otherwise the launch degrades to a fresh session with a newly minted pinned id.
- **Runtime** (`SessionManager.setupAutoRestart`, `session-manager.ts`): existence cannot certify resumability (transcripts can be corrupt, or garbage-collected after the bake). The session manager counts nonzero-code exits; 3 within 30 seconds is a crash loop, and it swaps once to a caller-precomputed `crashLoopFallback` launch. For architects that fallback is the fresh-launch variant (role injection + minted pinned id), precomputed on the resume branch and wired at all four resume-bake sites (two reconcile paths in `tower-terminals.ts`, two cold-spawn paths in `tower-instances.ts`). Its `onApply` callback repairs the architect row via `setArchitectSessionId`, so the unresumable id is never relearned.

The terminal layer stays harness-neutral: it never sees `--resume`, only "plan A fast-fails, apply plan B". Clean exits (code 0) never count toward detection, so a user quitting a healthy session repeatedly cannot lose a resumable conversation. `CODEV_SKIP_RESUME=1` is the manual escape hatch: `resolveArchitectLaunch` ignores stored ids entirely, forcing fresh launches for every architect.

#### Graceful Shutdown

Tower shutdown uses a multi-step process (orchestrated in `tower-server.ts` → `gracefulShutdown()`):

1. **Stop accepting connections**: Close HTTP server
2. **Close WebSocket connections**: Disconnect all terminal WebSocket clients
3. **Preserve shellper sessions**: Do NOT call `shellperManager.shutdown()` -- let the process exit naturally so OS closes sockets. Shellpers detect disconnection and keep running. SQLite rows are preserved for reconnection on next startup.
4. **Stop rate limit cleanup**: Clear interval
5. **Disconnect tunnel**: `shutdownTunnel()` (Spec 0097/0105)
6. **Tear down instances**: `shutdownInstances()` (Spec 0105)
7. **Tear down terminals**: `shutdownTerminals()` -- stops gate watcher, shuts down TerminalManager (Spec 0105)

**TerminalManager.shutdown()**: Iterates all PtySessions. Shellper-backed sessions are **skipped** (they survive Tower restart). Non-shellper sessions receive SIGTERM/SIGKILL.

```typescript
// TerminalManager.shutdown() — preserves shellper sessions
shutdown(): void {
  for (const session of this.sessions.values()) {
    if (session.shellperBacked) continue; // Survive Tower restart
    session.kill();
  }
  this.sessions.clear();
}
```

#### Worktree Pruning

Stale worktree entries are pruned automatically:

```bash
# Run before spawn to prevent "can't find session" errors
git worktree prune
```

This catches orphaned worktrees from crashes, manual kills, or incomplete cleanups.

### Platform Layer (Spec 1658)

Native Windows runs behind one seam, so POSIX behavior stays byte-identical and the Windows
branches are testable on macOS/Linux.

- **Seam**: `lib/platform.ts` (`hostPlatform()`, `isWindows()`). Runtime Windows branches ask it,
  never `process.platform`. Tests force it per test with `forceHostPlatform()` or per `describe`
  with `useHostPlatform()` (`src/__tests__/helpers/host-platform.ts`, both reset when the test
  finishes) and inject exec/fs. Real-Windows behavior is covered by the on-demand `windows.yml`
  workflow (dispatch only, never required).
- **Capabilities** (Spec 1658 Amendment 2): shared code does not branch on the platform; it asks a
  capability, each an interface in `lib/platform/<capability>.ts` with an implementation of the
  same name in `lib/platform/posix/` and `lib/platform/windows/`, and one accessor that picks by
  the seam:
  `commandLaunch()` (shell strings, scripts, bare-command spawns, which-probes, the terminal
  profile), `hostPaths()` (workspace canonicalization and keys, separators, builder-worktree
  matchers), `processes()` (census, start times, listening ports, session-tree teardown),
  `shellperTransport()` (endpoint, per-session secret, the reconnect gate, how a shellper's
  command line reads).
  The POSIX implementations are the pre-refactor macOS/Linux code, moved verbatim; site-specific
  POSIX forms are passed in by the caller rather than unified. The Windows implementations are
  adapters over the Windows modules below, which never import an accessor (no cycles). Existing
  entry points (`listProcessCensus`, `killSessionTree`, `workspaceKey`, `expandHomePath`, ...)
  keep their names and delegate. A platform branch that has one call site stays a plain
  `isWindows()` one-off (doctor sections, install checks, Tower start/stop, worktree links).
- **Layout** (Amendment 3): platform-specific code lives in a `posix/` or `windows/` folder of
  its own layer: `lib/platform/{posix,windows}/` for mechanism, `agent-farm/commands/windows/`
  for Tower's Windows start/stop (`tower-lifecycle.ts`). Everything outside those folders is
  shared. `lib/` does not import `agent-farm/`, except the older `lib/config.ts`
  (`validateCustomHarnessConfig`, a known residual).
- **Endpoint**: chosen by `shellperTransport()`; `terminal/shellper-endpoint.ts` holds the
  helpers that branch on the endpoint's form. POSIX: Unix socket `shellper-<id>.sock` (0600),
  reconnect gated on the start time and the socket file. Windows: named pipe
  `\\.\pipe\codev-shellper-<user>-<uuid>`, every connection gated on a per-session secret
  (other users can open a pipe by name), reconnect identity proven by the WELCOME.
- **Process tree**: `lib/process-tree.ts` `killSessionTree` / `waitForTreeExit` replace
  `process.kill(-pid)` (through `processes()`). Windows (`lib/platform/windows/process-tree.ts`): a
  fresh census snapshot (`windows/process-census.ts`, CIM via PowerShell; other callers share a
  short-TTL cached, coalesced read), then the session's Job Object (`windows/job-objects.ts`, one
  in-memory PowerShell helper per Tower, never KILL_ON_JOB_CLOSE), then `taskkill /T /F`, then the
  recorded survivors. Session jobs allow no breakaway (#1915, reversing Spec 1658 Phase 3b ruling
  (c)): the MSYS runtime breaks every native program Git Bash starts out of a job that allows it,
  which left the agent and all its tool-call processes outside their session's job. Without it they
  stay in, so ending the job ends the whole agent tree, as a process group does on POSIX.
  Because nothing can leave a session job, Tower refuses to run inside any (it checks the job of
  every live shellper at boot); `afx tower start` creates it outside through CIM.
  `servers/architect-session-holder.ts` keeps its own `ps` listing on POSIX rather than the census,
  so its entries carry a creation time, and its pre-reap PID-reuse check runs, on Windows only.
- **Console windows** (#1919): Tower started by `afx tower start` is `detached` (DETACHED_PROCESS),
  so it has no console, and an unhidden console child (`git`, `gh`, `ps`, a cron command) gets a
  visible window of its own. Every spawn reachable from Tower, `afx spawn` / `afx tower`, and the
  VS Code extension host passes `windowsHide: true` (Node ignores it off Windows), or carries a
  `// windows-console: <reason>` comment on the line above when it can never run on Windows.
  `src/__tests__/windows-console-spawn-guard.test.ts` walks those import graphs and enforces it.
  The extension spawns `afx` / `codev` / `porch` through `cli-process.ts` (`spawnCodevCli`,
  `execCodevCli`), which resolve `.cmd` shims and hide the window. A Tower started from inside a
  codev session (the CIM launch path) has a hidden console, so it does not show the flash.
  A hidden child has no console anyone can see, so it can never prompt: anything that might
  prompt (a `git fetch` / `git push` needing credentials) must be made non-interactive and fail
  instead, as `GitRefResolver`'s fetch (`GIT_TERMINAL_PROMPT=0`, a timeout) and porch's status
  push now are.
- **Process bootstrap and current-folder lookup** (#1911): every Codev process entry point (each
  `bin/*.js`, `tower-server.ts`, `shellper-main.ts`) imports `lib/process-bootstrap.ts` as its
  FIRST import; `process-bootstrap.test.ts` enforces it. Its one step today, on Windows, sets
  `NoDefaultCurrentDirectoryInExePath=1` (`lib/platform/windows/exe-search.ts`), so a bare-name
  spawn (`git`, `npm`) never resolves to a same-named file in the cwd (libuv and `cmd.exe` both
  honor it; node-pty already searches `PATH` only). Children inherit it: every persistent
  terminal Tower opens (architect, builder, shell tab) is built from Tower's own environment, and
  the non-persistent fallback's `windowsPtyBaseEnv` allowlist sets it explicitly, so every
  terminal carries it: in a `cmd.exe` terminal a current-folder program runs only as `.\name`.
  The VS Code extension host is shared, so it does not set the variable; `cli-process.ts`
  refuses an unresolved bare `codev`/`afx` name instead.
- **Resolvers**: `lib/platform/windows/git-bash.ts` (Git Bash: override, then install paths, then `PATH`; never the
  System32 WSL launcher), `codev-sdk/node/executable` (`findExecutable` with `PATHEXT`,
  `resolveSpawnable` turns an npm `.cmd` shim into the `node <entry>` or the `.exe` it runs, any
  other `.cmd` into `%COMSPEC% /d /s /c`, and throws before the spawn when that line is past
  `cmd.exe`'s 8,191 characters (#2389)),
  `windows/git-bash-launch.ts` (every Windows plumbing launch site routes through it),
  `lib/host-executable.ts` (host `which` and shell-free spawn form), `windows/msys-path.ts` (path
  translation across the Git Bash boundary), `lib/host-paths.ts`, and
  `agent-farm/lib/worktree-links.ts` (symlink, else junction / hard link / copy).
- **Install**: Windows Node needs a better-sqlite3 prebuild (Node 22 is the supported, tested version); a
  preinstall gate fails other versions with that message instead of a node-gyp build. `engines.node` is `>=22` (#1944).
- **Workspace keys** (finding M6): Windows paths are case-insensitive but every workspace key
  (Tower's registry, `workspace_path` in global.db) is an exact string, and VS Code (`c:\`) and
  Git Bash (`C:\`) spell one directory differently. Invariant: every raw workspace path that
  keys anything goes through `workspaceKey()` (`agent-farm/utils/workspace-path.ts`: on Windows
  `realpathSync.native`, upper-case drive, per-process cache; identity on POSIX); every
  workspace-keyed in-memory collection is a `WorkspaceKeyedMap` (`servers/tower-terminals.ts`),
  which applies it in its accessors; and on Windows boot Tower collapses stored spellings onto
  the canonical key (`db/canonicalize-workspace-paths.ts`) without ever deleting a row whose
  process is still running (liveness is PID-reuse checked against the recorded start time).
  POSIX is unchanged; macOS case-insensitivity is #1870.

### Security Model

Agent Farm is designed for local development use only. Understanding the security model is critical for safe operation.

#### Network Binding

All services bind to `localhost` by default:
- Tower server + Dashboard + WebSocket terminals: `127.0.0.1:4100`
- No external network exposure

##### Bridge Mode

Bridge mode enables Tower to bind to non-localhost addresses for container access.
It requires an explicit opt-in via two environment variables:

- `BRIDGE_MODE=1` — Required to enable non-localhost binding. Without this flag, Tower
  only binds to `127.0.0.1` regardless of other settings.
- `BRIDGE_TOWER_HOST` — The bind address used when `BRIDGE_MODE=1` is set. Default:
  `127.0.0.1`. Accepted values: `0.0.0.0` (all interfaces), `127.0.0.1`, `localhost`,
  valid IPv4 literals, and bracketed IPv6 literals (e.g., `[::1]`).

When bridge mode is enabled, Tower logs a warning on startup:
`Bridge mode is ENABLED — Tower is listening on 0.0.0.0 network interfaces.`

**Note:** `BRIDGE_TOWER_HOST` has no effect unless `BRIDGE_MODE=1` is also set.

#### Authentication

**Current approach: None (localhost assumption)**
- Dashboard has no login/password
- Terminal WebSocket endpoints have no authentication
- All processes share the user's permissions

**Justification**: Since all services bind to localhost by default, only processes running as the same user can connect. External network access is blocked at the binding level. If bridge mode is enabled with `BRIDGE_MODE=1`, ensure your firewall restricts access accordingly.

#### Request Validation

The dashboard server implements multiple security checks:

```javascript
// Host header validation (prevents DNS rebinding)
if (host && !host.startsWith('localhost') && !host.startsWith('127.0.0.1')) {
  return false;
}

// Origin header validation (prevents CSRF from external sites)
if (origin && !origin.startsWith('http://localhost') && !origin.startsWith('http://127.0.0.1')) {
  return false;
}
```

#### Path Traversal Prevention

All file operations validate paths are within the project root:

```javascript
function validatePathWithinProject(filePath: string): string | null {
  // Decode URL encoding to catch %2e%2e (encoded ..)
  const decodedPath = decodeURIComponent(filePath);

  // Resolve and normalize to prevent .. traversal
  const normalizedPath = path.normalize(path.resolve(projectRoot, decodedPath));

  // Verify path stays within project
  if (!normalizedPath.startsWith(projectRoot + path.sep)) {
    return null; // Reject
  }

  // Resolve symlinks to prevent symlink-based traversal
  if (fs.existsSync(normalizedPath)) {
    const realPath = fs.realpathSync(normalizedPath);
    if (!realPath.startsWith(projectRoot + path.sep)) {
      return null; // Reject symlink pointing outside
    }
  }

  return normalizedPath;
}
```

#### Worktree Isolation

Each builder operates in a separate git worktree:
- **Filesystem isolation**: Different directory per builder
- **Branch isolation**: Each builder has its own branch
- **No secret sharing**: Worktrees don't share uncommitted files
- **Safe cleanup**: `afx cleanup` removes a worktree only when its lane is finished and nothing in it would be lost; `--force` waives only the merged-PR check (Spec 1448)

#### DoS Protection

Tab creation has built-in limits:
```javascript
const CONFIG = {
  maxTabs: 20, // Maximum concurrent tabs
};
```

#### Security Recommendations

1. **Never expose ports externally**: Don't use port forwarding or tunnels
2. **Trust local processes**: Anyone with local access can use agent-farm
3. **Review worktree contents**: Check `.builder-*` files before committing
4. **Use `--force` carefully**: Understand what uncommitted changes will be lost

---

## Technology Stack

### Core Technologies
- **TypeScript/Node.js**: Primary language for agent-farm orchestration CLI. The compiler version is pinned **once** in the `pnpm-workspace.yaml` `catalog:` (currently `typescript: ^6.0.3`); every workspace member references it as `"typescript": "catalog:"`. Bump the catalog entry — never a single package — to keep the six manifests in lockstep (Issue #1187 unified a prior 5.7/5.9 drift). Note: TS 6 changed the `types` compiler-option default to `[]` (was: auto-include every `@types/*`), so packages using Node globals must declare `"types": ["node"]` explicitly (see `packages/core`, `packages/codev`), and Vite apps need a `vite-env.d.ts` triple-slash reference for the `vite/client` ambient types.
- **Shell/Bash**: Thin wrappers and installation scripting
- **Markdown**: Documentation format for specs, plans, reviews, and agent definitions
- **Git**: Version control with worktree support for isolated builder environments
- **YAML**: Configuration format for protocol manifests
- **JSON**: Configuration format for agent-farm (`.codev/config.json` at project root) and state management

### Agent-Farm CLI (TypeScript)
- **commander.js**: CLI argument parsing and command structure
- **better-sqlite3**: SQLite database for atomic state management (WAL mode, `synchronous = FULL` — commits fsync before acknowledging, so a committed removal can't be rolled back by OS crash; ~26µs/commit on SSD, acceptable at global.db's lifecycle-event write rate — Issue #1150)
- **Session-tree teardown**: `lib/process-tree.ts` (`killSessionTree`; see Platform Layer), which replaced `tree-kill`
- **Shellper processes**: Detached Node.js processes for terminal session persistence (Spec 0104)
- **node-pty**: Native PTY sessions with WebSocket multiplexing (Spec 0085)
- **React 19 + Vite 6**: Dashboard SPA at `apps/web/` (standalone workspace member)
- **xterm.js**: Terminal emulator in the browser dashboard (with `customGlyphs: true` for Unicode)

### VS Code Extension
- **VS Code Extension API**: TreeViews, Pseudoterminal, StatusBar, Commands, Decorations
- **esbuild**: Bundles extension + codev-sdk into single `dist/extension.js`
- **ws**: WebSocket client for terminal binary protocol

### Testing Framework
- **Vitest**: Unit and integration tests (`packages/codev/src/__tests__/`)
- **Playwright**: E2E browser tests (`packages/codev/tests/e2e/`)

### External Tools (Required)
- **git**: Version control with worktree support for isolated builder environments
- **gh**: GitHub CLI for PR creation and management
- **AI CLIs** (all three required for full functionality):
  - **claude** (Claude Code): Primary builder CLI
  - **gemini** (Gemini CLI): Consultation and review
  - **codex** (Codex CLI): Consultation and review

### Supported Platforms
- macOS (Darwin)
- Linux (GNU/Linux), including WSL 2
- Native Windows 10/11, x64 and ARM64 (Spec 1658; see Platform Layer)
- Requires: Node.js 22+ (tested on 22), Bash 4.0+ (Git Bash on Windows), Git 2.5+ (worktree support), standard Unix utilities (plus `jq` on Windows)
- Native addon: node-pty (compiled during npm install on Linux, may need `npm rebuild node-pty`; prebuilt on Windows)
- Runtime directory: `~/.codev/run/` for shellper Unix sockets (created automatically with `0700` permissions); Windows uses named pipes

## Monorepo Structure

The repository uses pnpm workspaces (`packages/*` + `apps/*`). Shared libraries
live in `packages/`; end-user client surfaces live in `apps/`:

| Package | npm Name | Purpose |
|---------|----------|---------|
| `packages/codev` | `@cluesmith/codev` | CLI + Tower server (published to npm) |
| `packages/core` | `@cluesmith/codev-core` | Server-side runtime: local-key issuance, homedir paths (published to npm) |
| `packages/sdk` | `@cluesmith/codev-sdk` | Client SDK for Tower: TowerClient, workspace encoding, EscapeBuffer, ReconnectPolicy, SSE, pure grouping/naming helpers. Environment-agnostic (browser / Node / React Native): zero runtime deps, injected auth + transport, CI-enforced import boundary. Its `/node` subpaths also host shared Node-side utilities (see the charter below). Never imports codev-core (published to npm) |
| `packages/types` | `@cluesmith/codev-types` | Shared TypeScript types: WebSocket protocol, API shapes, SSE events (dev dependency only) |
| `packages/config` | `@cluesmith/codev-config` | Shared tsconfig base (cross-project) |
| `packages/artifact-canvas` | `@cluesmith/codev-artifact-canvas` | Reusable React surface for rendering/reviewing Codev markdown artifacts |
| `packages/workspace-views` | `@cluesmith/codev-workspace-views` (private, source-exported) | The Work and Attention React views, shared by the dashboard and the VS Code extension; each host supplies its I/O through a host adapter (#1963) |
| `apps/web` | `@cluesmith/codev-web` | React dashboard SPA (built into codev package) |
| `apps/vscode` | `codev-vscode` (Marketplace: `cluesmith.codev-vscode`) | VS Code extension |
| `apps/streamdeck` | `@cluesmith/codev-streamdeck` (private; Elgato plugin UUID `com.cluesmith.codev`) | Stream Deck plugin — outside-in controller: overview reads + SSE + command-relay verbs via the sdk's `controller`/`node` subpaths. Imported from codev-integrations under #1347; packs on demand into a `.sdPlugin` Marketplace bundle (not yet Marketplace-distributed — initial Maker Console submission is a tracked follow-up), versioned in workspace lockstep (manifest `Version` = package version + build segment, pinned by a version-sync test) |

**Dependency graph:**
```
codev-types (wire contracts; the ONLY package imported by both sides)
     ↓                                    ↓
codev-core (server: key issuance,   codev-sdk (client: TowerClient, SSE,
  homedir paths)                      EscapeBuffer, pure helpers)
     ↓                                    ↓
codev (CLI + Tower)                vscode (extension)     dashboard (React SPA)
  imports core + sdk                 imports sdk            imports sdk
  imports types (dev)                imports types (dev)    imports types (dev)

streamdeck (Elgato plugin)
  imports sdk only (controller + node subpaths; own import-boundary test)
```

**Isolation invariant (issue #1189):** `codev-core` and `codev-sdk` never import
each other; both import only `codev-types`. Enforced by tests on both sides
(`packages/sdk/src/__tests__/import-boundary.test.ts`, which also bans Node
builtins / `vscode` / direct `fetch` from the sdk's environment-agnostic graph,
and `packages/core/src/__tests__/no-sdk-import.test.ts`). The one sanctioned
duplication: Tower's own reconnect backoff + WS close code live in a private
copy at `packages/codev/src/agent-farm/lib/reconnect-backoff.ts` because the
server must not import the client sdk.

**sdk charter (#1658 integration review).** The sdk has two roles. Its environment-agnostic
graph is the single implementation of how anything talks to Tower. Its `/node` subpaths
(`./node`, `./node/executable`) hold **small Node-only helpers that the CLI, Tower and the VS Code
extension all need, even ones unrelated to Tower**: `node` holds local-key auth, and
`node/executable` holds `PATHEXT` executable and `.cmd` shim resolution. A new shared Node utility lands under a `/node` subpath by this
decision; it still follows the isolation invariant (no codev-core import, zero runtime deps) and
never leaks into the environment-agnostic graph.

**Build order:** `pnpm build` from root builds artifact-canvas (consumed by the VS Code extension; zero workspace deps, so no ordering hazard) and then `@cluesmith/codev`, whose own build script first builds its graph-derived workspace-dependency closure via `pnpm --filter "@cluesmith/codev^..." build` (types, sdk, core, apps/web in topological order, then the dashboard copy — Issue #1352, replacing the drift-prone hand-list). The closure guarantees `types/dist` exists, which the VS Code extension's esbuild bundle needs: it resolves the package's runtime `exports.default` (`./dist/index.js`), and a missing `types/dist` breaks the extension build even though tsc and vite resolve it from source via `exports.types` (`./src/index.ts`).

**Publishing:** `codev-core` and `codev-sdk` must be published to npm before `codev` (runtime dependencies).

**Published-SDK canary:** with every sdk consumer now on `workspace:*`, nothing in normal CI exercises the *published* npm artifact. `.github/workflows/sdk-canary.yml` rebuilds `apps/streamdeck` against `@cluesmith/codev-sdk@latest` from the registry (types, tests, bundle, validate) — manual-only until the sdk's first npm publish; enable its weekly cron after that release (#1347, mitigation from #1189).

**Per-package build tools:** most packages compile with plain `tsc`; `apps/web` uses Vite; `apps/vscode` uses esbuild; `packages/artifact-canvas` produces its dual-format (CJS + ESM) library via **tsdown** (Rolldown-powered, the maintained successor to tsup — migrated in Issue #1187). tsdown emits per-format filenames (`index.mjs`/`index.d.mts` for ESM, `index.cjs`/`index.d.cts` for CJS), so the package's `exports` map uses nested `import`/`require` conditions each pointing at their matching declaration file.

## VS Code Extension

The VS Code extension (`apps/vscode`) is a thin client over Tower's existing API. It adds VS Code-specific UI on top of `TowerClient` from `@cluesmith/codev-sdk` — no Tower logic is reimplemented.

**Listing a builder and opening one read different sources, coupled by a NAME (#1473).** The Agents view lists from `GET /api/overview`, which is filesystem-derived: `discoverBuilders` does a `readdirSync` of `<workspace>/.builders/`, and each row's **`id` is the directory name verbatim** while its `roleId` is `worktreeNameToRoleId(dirName)` (`overview.ts:475-512`, e.g. `pir-1473` → `builder-pir-1473`). Clicking that row hands the same **`b.id`** (`views/builders.ts:439`) to `openBuilderByRoleOrId` → `resolveBuilderTerminal` → `resolveAgentName` (`agent-names.ts:39-60`), which matches it against **`/api/state`**'s ids — sourced from Tower's live terminal registry — by exact or **tail** match. So the directory name must satisfy *both*: derive the registered roleId, and exact- or tail-match it. A name that satisfies only the first (`pir-1473-probe` → roleId `builder-pir-1473`, which does not end with `-pir-1473-probe`) lists fine and resolves `missing` on click, surfacing as "…terminal isn't available yet" against a row sitting right there. Nothing else documents this coupling, and verifying `/api/overview` does not test it.

**How the views refresh from Tower events (#2036).** Tower broadcasts every SSE event to every window, so each consumer scopes and paces itself. `OverviewCache` skips an event whose envelope names another workspace (`WorkspaceScope`, fail-open: anything not provably another workspace refetches; paths resolve through the sdk's `resolveWorkspaceIdentity`, memoized, never per event). It throttles the rest to one leading plus one trailing fetch per 300 ms. It fires `onDidChange` only when `overviewSignature` changed (the payload without `idleMs`, `lastDataAt` and `activityAt`, which move on almost every fetch, plus what the rows render from them: each builder's row label with its elapsed badge, each architect's state, and the attention ages), or after 10 minutes (the backlog's hour- and day-granular ages and the Code Review panel's sent-comment ages are not in the signature and can lag that long). `TowerFleetCache` refetches only the workspace an event names when it holds that workspace as active, and does a full fan-out otherwise. It keeps a list sequence and per-workspace sequences, and caps its debounce at 1 s. The Status view holds only local state (the Codev CLI row and the Tower connection row; its tunnel and cron rows were removed) and subscribes to no SSE event. An expanded builder row in an act-mode tree (Agents, the Cockpit's own workspace) reads its file list off-tree every TTL + 1 s through `ExpandedBuilderRefresher` and refreshes the row only when that list changed (in the web IDE every re-queried level is a round trip, so refreshing unconditionally lit the progress bar on a cycle); it fires the latest rendered row object, because VS Code resolves a targeted `onDidChangeTreeData(element)` by element identity and silently ignores a stale one.

**Contextual bottom panel (#1049, `src/contextual-panel/`).** The extension's first `WebviewViewProvider` (all other panel/sidebar views are trees). It splits a **pure, `vscode`-free core** — `resolver.ts` (`resolveMode`), `surface-context.ts` (`deriveSurfaceContext`/`surfaceKey`), `pills.ts`, `messages.ts` — from the `vscode`-touching host: `surface-reader.ts` (classifies the active tab, reads live state) and `panel-provider.ts` (subscribes the trigger set, posts a `ModeDescriptor`). The core is source-scan-tested to stay pure. Two VS Code gotchas the panel works around: the multi-file diff (`vscode.changes`) has **no typed tab input** even in 1.105 (classify via `activeTextEditor` gated by the active tab's type); and with `retainContextWhenHidden` the provider re-posts its cached descriptor on `onDidChangeVisibility` because `resolveWebviewView` does not re-fire. The panel is purely contextual — no pinning, no persisted state. **Attention body (#1553):** the fallback view's roll-up (builders at gates, builders waiting on input, held messages, queued feedback, honest empty state) is projected by `deriveAttention(OverviewData)` — a **pure cross-client helper co-located with `isIdleWaiting` in `@cluesmith/codev-sdk/builder-helpers`**, not extension-local, so a future dashboard/Stream Deck attention view shares one definition and can't drift. The projection rides beside the descriptor on the `RenderMessage` (keeping `ModeDescriptor`/the resolver pure), and the provider re-posts it on `overviewCache.onDidChange` only while Attention is showing. Colors reuse the sidebar's exact `ThemeColor` tokens for the same states (`notificationsWarningIcon` blocked, `notificationsInfoIcon` idle). **Review-queue body (#1559):** Code Review mode (a builder diff) shows the builder's pending comments, its sent-but-unconfirmed comments (#1562), and the files those comments anchor to. The same body renders below Builder Inspector's placeholder, so the queue follows the builder's terminal too. It is projected by an **extension-local** pure `deriveCodeReview` (`contextual-panel/code-review.ts`), unlike `deriveAttention`, because the queue is a worktree file owned by `ReviewQueueStore`, not overview wire data. A builder terminal carries the Tower-canonical id while the queue is keyed by the bare overview id, so `queueBuilderIdFor` maps the two through the overview's `roleId` with the SDK's `resolveAgentName` tail-match; an ambiguous match shows no queue. The resolved key rides on `RenderMessage.reviewBuilderId`. The provider re-posts on `onDidChangeQueue` for that key, and on overview changes in Builder Inspector mode. It also asks the store to load a queue the diff path never loaded. Inbound messages are validated, and each is honored only for the shown key: `review-action` runs `codev.submitReview` (pending only), `codev.discardReviewComments`, `codev.resendReview` or `codev.markReviewDelivered`, one at a time; `open-location` runs `codev.openBuilderFileLocation`, which opens the builder's per-file diff at the line (or the worktree file when it is not a changed file). The queue logic stays in `review-queue/submit.ts`.

### Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                    VS Code Extension                          │
│                                                               │
│  ConnectionManager (singleton)                                │
│  ├── TowerClient (from @cluesmith/codev-sdk)                 │
│  ├── AuthWrapper (SecretStorage + readLocalKey)               │
│  ├── WorkspaceDetector (opened folder must contain           │
│  │                      .codev/ or codev/; no ancestor walk) │
│  ├── SSEClient (real-time state updates)                      │
│  └── TowerStarter (auto-start as detached daemon)             │
│                                                               │
│  UI Layer                                                     │
│  ├── Sidebar: 7 TreeView sections (overview + team + status)  │
│  ├── Panel: codevPanel container (#812) for wide-short views  │
│  ├── Terminals: Pseudoterminal ↔ WebSocket binary protocol    │
│  ├── Status Bar: builder count + blocked gates                │
│  ├── Commands: spawn, send, approve, cleanup, tunnel, cron    │
│  └── Review: snippet + Decorations API highlighting           │
│                                                               │
│  esbuild → dist/extension.js (bundles codev-sdk inline)      │
└──────────────┬───────────────────────────────────────────────┘
               │ HTTP + WebSocket + SSE (localhost:4100)
┌──────────────▼───────────────────────────────────────────────┐
│                    Tower Server                               │
│              (unchanged — same API as browser dashboard)      │
└──────────────────────────────────────────────────────────────┘
```

### Key Design Decisions

- **Thin client**: All state stays in Tower/shellper. Extension is a viewport, not a second orchestrator.
- **TowerClient reuse**: Extension imports `TowerClient` from `codev-sdk` — same class the CLI composes. No duplicate REST/auth/encoding logic. The extension injects its own auth (SecretStorage-cached reader over `@cluesmith/codev-sdk/node`).
- **TerminalLocation.Editor**: Terminals open directly in editor area via `ViewColumn.One` (architect) and `ViewColumn.Two` (builders). Uses stable VS Code API, not the undocumented `moveIntoEditor` command.
- **Subpath exports**: `codev-sdk` uses subpath exports (`./tower-client`, `./escape-buffer`, etc.); its environment-agnostic graph is Node-builtin-free by CI-enforced test, so nothing can leak into the dashboard's Vite build or a Metro bundle.
- **Injectable auth**: `TowerClient` accepts a `getAuthKey` callback. CLI uses `ensureLocalKey()` (creates key if missing). Extension uses `readLocalKey()` + `SecretStorage` (never creates keys).
- **Editor-tab webviews (#920)**: Richer-than-TreeView surfaces use `vscode.window.createWebviewPanel` (editor area), not a sidebar `WebviewView`. Pattern: the panel is a thin view that posts debounced criteria to the extension host; **filtering/sorting runs host-side** in vscode-free pure helpers (`views/backlog-filter.ts`, vitest-tested) so logic stays testable and sensitive data (e.g. issue bodies) never crosses into the webview — only display rows do. HTML/CSS/JS live in a sibling `*.template.ts` (no esbuild asset-copy step); theming is **CSS variables only** (`--vscode-*`) so dark/light/high-contrast render natively; CSP is nonce'd. First instance: the "Search Backlog" panel (`webviews/backlog-search-panel.ts`), fed by the dedicated `issue-search` forge concept → `GET /api/issue-search` (kept separate from `issue-list` so `/api/overview` stays body-free).
- **Panel view container (#812)**: The extension contributes view containers to **two** locations — `activitybar.codev` (the 7-section sidebar) and `panel.codevPanel` (bottom panel, wide-short geometry). The panel hosts views whose shape suits a wide layout. It carries `codev.dev` (a `TreeDataProvider`, #921) and the contextual `codev.contextualPanel` (a `WebviewViewProvider`, #1049) — VS Code lets tree and webview views coexist in one container. **#1049 retired the original `codev.panelContainerEmpty` placeholder view + its dead context-key flip** (it could never render, since `codev.dev` seeded the key `false` unconditionally); the follow-ups once tracked as sibling tabs (#813/#814/#815) are rescoped to render into the contextual panel's modes, not their own tabs. VS Code gives no control over panel-tab *position* (it lands last, in the `…` overflow), so the extension does a one-time, globalState-guarded reveal (`workbench.view.extension.codevPanel`) on first activation for discoverability.
- **Codev Dev surface (#921)**: The single `afx dev` PTY gets two complementary surfaces, both driven off the one `TerminalManager.onDidChangeDevTerminals` event (single source of truth, so chip and tab never drift on start/stop/swap): a `codev.dev` panel `TreeDataProvider` (first real `codevPanel` tenant — status header of target / live-ticking uptime / best-effort port, plus title-bar Stop / Restart / Switch-Target / Show-Hide-sidebar actions gated by a `codev.devRunning` key) and an always-visible **status-bar chip** (`StatusBarItem`, left, priority 99) shown only while a dev runs, clicking through to the tab. The native `Codev: <name> (dev)` terminal stays as the output surface (coexist) — the new tab is a status/control surface, not an output mirror, so there is no second PTY/xterm re-plumbing. Uptime needs a start time `listDevTerminals()` doesn't carry, so `TerminalManager` keeps a `builderId → startedAt` map. Pure formatters (`views/dev-format.ts`: uptime, port-from-config) are vitest-tested.
- **Startup CLI preflight (#791)**: On `activate()` the extension verifies the `codev` CLI is installed and at least its own `package.json` version (`codev --version`, resolved like `resolveAfxPath`, cached per session, 400ms-bounded, fire-and-forget so activation never blocks). Missing → `Get started with Codev` walkthrough; outdated → upgrade notification; either dismissed → CLI-dependent commands no-op with one "run setup" toast. Commands register through two helpers — `reg` (unguarded) and `regCli` (guarded) — so the registrar name *is* the guard policy (no separate list). Preflight also sets the `codev.cliReady` context key, which drives the walkthrough's Verify-step completion. Lives in `src/preflight/` (`preflight-core.ts` pure + unit-tested, `preflight.ts` vscode glue).
- **Markdown Preview / artifact-canvas host integration (#859)**: The first integration of the shared `@cluesmith/codev-artifact-canvas` React surface into a host. A read-only `CustomTextEditor` (`codev.markdownPreview`, `priority: "option"` so it never replaces the default `.md` editor; selector scoped to `**/codev/{specs,plans,reviews}/**/*.md`) renders an artifact and lets a reviewer add comments by hovering a block and clicking `+`. It is the extension's **first bundled React webview**: a *second* esbuild entry (`esbuild.js`, browser/IIFE, bundles react/react-dom/the canvas + emits `markdown-preview.css`), type-checked by a dedicated `tsconfig.webview.json` (DOM libs) since the host `tsconfig.json` excludes the browser dir. Host↔webview bridge (`markdown-preview/preview-provider.ts`, HTML in a sibling `preview-template.ts` per #920; the two `postMessage` directions are a named protocol in `markdown-preview/messages.ts`, `HostToWebviewMessage` / `WebviewToHostMessage`, shared by both ends so they can't drift — #1107): the host posts **raw** document text + parsed markers; the webview mounts `<ArtifactCanvas>`; the reviewer's `+`/Enter opens an **inline composer rendered in-flow below the block** (`overlays/CommentComposer.tsx`, portalled into a placeholder there — #1107 replaced the old center-top `showInputBox`); on submit `onAddComment(line, text)` → host `WorkspaceEdit` → the round-trip goes through the file text. (Host-side inbound `postMessage` data is untrusted, so the host still validates payload fields at runtime despite the named type.) **Cross-cutting invariants this established**: (1) the on-disk REVIEW-marker convention (`<!-- REVIEW(@author): text -->`, a marker annotates the nearest non-marker line above it) lives in `@cluesmith/codev-sdk/review-markers` so every host (vscode now, dashboard later) writes/parses identical bytes — the editor Comments-API path (`comments/plan-review.ts`) shares it. (2) The canvas renderer runs markdown-it with **`html: true` + DOMPurify as the sole guard** (#1042 amends spec-945 D7: safe static HTML renders, scripts/handlers/`javascript:` stripped, document JS never executes) and **strips full-line HTML comments before block parsing** with a cleaned→original line map (#1036), so markers never render as text and never split a multi-line block while `data-line` stays accurate.
- **Full-row "+" affordance — row-scoped geometry contract (#1343)**: The canvas's add-comment affordance follows the GitHub-diff pattern: every top-level block is a full-width row carrying its own **block-local leading space** (`--codev-canvas-gutter` padding on `.codev-artifact-canvas-body > [data-line]`; there is no canvas-level gutter), and the "+" renders **inside the hovered row's own DOM** (a single wrapper node moved between rows, React portal into it), positioned only against that row — pointer-line tracked in tall blocks, first-line centered on keyboard focus. This replaced the #863 canvas-anchored overlay and deleted the #1236 grace/pin damping outright (with trigger and target coincident, instant re-anchor and immediate dismiss are correct). **Contract**: affordance geometry must stay row-scoped — no `offsetTop`-against-the-canvas positioning, no canvas-level gutters — because #1380's multi-column mode relies on rows carrying their gutter and affordance through CSS column fragmentation (block padding fragments; absolutely-positioned canvas geometry does not). Known v1 limitation: a horizontally-scrolled wide table carries its "+" with the scroll (`pre` is immune — its scroll container is the inner `code`, so the row box holding the "+" never scrolls).
- **Horizontal reading mode — mode semantics live in the canvas package (#1380)**: `<ArtifactCanvas>` owns the reading mode end-to-end (vocabulary, coercion of untrusted values to `vertical`, the toggle, CSS multicol mechanics via `.codev-canvas-mode-horizontal` on the root scoping `column-width`/`column-fill: auto` onto the body, wheel remap, column paging, fragment-aware "+" placement in flow coordinates, progress readout, minimap suppression). Hosts have exactly two jobs (spec 1380 Constraint 3): a **height context** (a `height: 100%` chain; an unbounded embed self-bounds to `100vh`) and **per-user persistence** via `initialReadingMode`/`onReadingModeChange` (VS Code: `globalState` behind `sanitizeReadingMode`; dev page: `localStorage`). The VS Code webview **bootstraps the persisted mode inside the initial HTML** (`data-reading-mode` on `#root`) because the canvas mounts before the first host message — a later message cannot initialize it; only `WebviewToHostMessage` gained a member (`readingModeChange`). Renderer invariant from the same project (#1396): **fence rows carry `data-line` on the `pre`** (matching `code_block`), with `tabindex` retained on the inner `code` because it is the fence's scroll container — `pre[data-line]` selectors are meaningful again, and fences are two tab stops by design. Fragmentation protection is enforced with descendant selectors plus height caps derived from the JS-published `--codev-canvas-column-height`, because Chromium fragments-and-overflows a protected block taller than the column rather than honoring `break-inside: avoid`. Real-browser regression suite: `packages/artifact-canvas/playwright/` (own `@playwright/test` devDep, vite `examples/` webServer, `canvas-browser` CI job). **Vertical-mode scroll container (#1501)**: in vertical reading mode the **host page** (the document scrolling element) is the vertical scroller, NOT the canvas body — the body only becomes a scroll container in horizontal mode (`overflow-x: auto`). `viewportStartLine` already encodes this (it measures block visibility against the window top, not the body rect), and the `viewport-down`/`viewport-up` command (the Stream Deck Scroll dial on a canvas) pans that document scroller. A host that puts the canvas inside its own `overflow` scroller would break `viewportStartLine` too, so this is a single shared host contract, not a per-command assumption.
- **Review-comment edit + preview-side delete — line+content identity (#1055)**: Extends the #859 review-marker surfaces to a full edit (both surfaces) + preview-delete tool **without any on-disk format change** (a stable-ID "format v2" was explicitly deferred to #1131). The identity a surface uses to locate one marker is its **physical file line** (`markerLine`), surfaced by `parseReviewMarkers` (the parser's own loop index) so a stack of comments on one block — which all share the annotated `line` — is individually addressable. `@cluesmith/codev-sdk/review-markers` owns the shared mechanics: `matchesExpectedMarker(lineText, author, bodyPrefix)` is an **optimistic-concurrency check** (author + whitespace-normalized body-prefix) and `rewriteReviewMarkerBody` re-serializes a marker's body while reading the author *off the existing line* (an edit can never reassign authorship). Every mutating write verifies first: the preview host (`markdown-preview/preview-provider.ts`, message types `editComment`/`deleteComment`) re-reads the line at `markerLine` and, on mismatch (the file changed between click and write), **refuses the write, re-pushes the document, and surfaces an info toast** rather than corrupting a different marker — the preview auto-refreshes anyway, so a race fails loudly. The canvas exposes optional `onEditComment`/`onDeleteComment` props (a read-only host renders plain cards) and per-card edit/delete affordances built as imperative DOM with inline stroke SVGs (host-agnostic — the webview can't assume VS Code's codicon font); a delegated body click routes them by `data-marker-line`. The editor Comments-API path (`comments/plan-review.ts`) gained an edit action (`ReviewComment` class carrying its parent thread; `startEditReviewComment` flips `mode` to `Editing` and **reassigns `thread.comments`** since VS Code only re-renders on reassignment; `saveEditReviewComment` rewrites via the same core helper). Multi-line bodies still collapse to one line at write time (`serializeReviewMarker` normalizes whitespace) — inherent to the single-line marker, deferred to #1131.
- **Builders diff-review: navigation + active-file sync (#1060/#1066)**: The "current builder/file" in a diff review is **derived from the active editor, not stored**. The diff-inject registry (`diff-inject-codelens.ts`) maps each right-side worktree fsPath → `{ builderId, relPath, hunks }`; because a worktree-absolute path is unique per builder, two builders that changed the same relative path stay distinct. Everything keys off `getDiffInjectEntry(activeEditor.fsPath)`: cross-file keyboard nav (`codev.diffNextFile`/`diffPreviousFile`, #1060) and the Builders-tree active-file reveal (#1066). Navigation walks **one builder's** changed-file list (it never crosses builders) in the **visible tree order** — depth-first via `flattenTreeOrder(buildFilePathTree(...))` in tree-view mode, raw git `--name-status` order in flat mode — and **wraps** at both ends (`computeNavTarget` modulo) to match VSCode's built-in hunk navigation, which also wraps. The reveal (#1066, Explorer-style, gated by `codev.buildersAutoReveal`) requires two pieces of TreeView groundwork: file rows carry a stable `<builderId>::<relPath>` id and `BuildersProvider.getParent` reconstructs the full chain (file → compacted folder(s) → builder → group), since `reveal` matches by id and walks parents while the subtree is still collapsed. It fires on **both** the active-editor change AND the diff-inject registry change, because a programmatic diff open registers its entry *after* the editor activates (same dual-trigger the lens context-key sync uses).
- **Agents view + group-by axes (#1104)**: The sidebar's primary work view is **Agents** (view id `codev.agents`, formerly `codev.builders` — only the user-facing id/label changed; internal symbols like `BuildersProvider` and the `codev.buildersGroupBy` setting keep their names). It groups in-flight builders by **exactly one of three axes** (`stage` | `area` | `architect`), each a `BuilderGrouping` strategy in `views/builder-grouping.ts`; `architect` groups by `spawnedByArchitect` (null folds into `main`, matching the affinity router) and a childless architect produces no group, so the work view shows owners-of-work while the *full* roster stays in Workspace > Architects. The axis is a single toolbar button (see the no-`toggled` lesson). The architect roster the Add-Architect flow needs rides on **`/api/overview` as `architects: ArchitectState[]`** (additive wire field), built by a shared `liveArchitects(entry, manager)` helper in `live-agents.ts` (moved out of `tower-routes.ts` by Spec 2045) reused by the `/api/state` dashboard-state path and the machine's agents read so the payloads can't drift — `liveArchitects` (running-session set, from `terminal_sessions`) is distinct from state.ts's `getArchitects` (persisted `architect` table). `Codev: Add Architect` is conversational: it resolves `main` from that roster and routes a request via `sendMessage('architect:main', …)` rather than creating the architect directly.
- **IDE-mode dual activation + layer model (#1144)**: One extension artifact ships through two channels, the marketplace vsix (guest mode) and the same files baked into the Codev IDE fork as a built-in (IDE mode), with the split made at **runtime** via `vscode.env.appName === CODEV_IDE_APP_NAME` (`src/ide-mode.ts`; the constant is a **cross-repo contract** with the fork's product.json `nameLong` and the only place the string is spelled; a user-installed marketplace copy shadowing the built-in is safe because detection is appName-based, not channel-based). `activationEvents` includes `onStartupFinished`, so `activate()` runs in **every window of every install**; which side effects may fire is decided by a pure activation-tier model: `full` (a codev workspace is open), `ide-empty` (IDE with no codev workspace: Tower-level surfaces + empty-window onboarding), `dormant` (guest with no codev workspace: **provably inert**, meaning no Tower auto-start, no preflight, no status bar, no focus steal, no state writes; commands/providers still register so palette invocations degrade gracefully). `activationPolicy(tier)` is the unit-tested switchboard; the five gated side effects live in `extension.ts`. Three context keys drive the UI: `codev.ideMode`; `codev.hasWorkspace` (**codev-workspace-presence**: the opened folder itself contains `codev/`/`.codev/` or the `codev.workspacePath` override points at one; deliberately NOT bare folder-presence, and detection deliberately does **no ancestor walk**, so a codev-enabled home directory cannot leak into every window under it); and `codev.stateKnown` (set first-thing in `activate()`; unset context keys evaluate *false*, so `viewsWelcome`/`when` clauses gate on it to avoid asserting wrong states during the workbench-restore-to-activation gap, and a `!codev.stateKnown` "Loading Codev…" welcome covers the pre-provider window). Workspace-bound views carry `when: codev.hasWorkspace`; the Agents view is the ungated anchor carrying per-quadrant welcome content. The IDE empty-window onboarding (container focus, one-time globalState-gated first-run toast + the #791 walkthrough) is **runtime code by hard constraint**: extension-contributed `configurationDefaults` register asynchronously and race first render (fork-verified, roughly 1-in-3 leak), so nothing first-launch-visible may ride on them.
- **Builder review-comment queue (#1037)**: The builder diff carries two feedback surfaces that **never merge state**: #789's fire-and-forget forward-to-PTY injection, and a structured per-builder comment queue. Queued comments persist in `.builders/<id>/.codev/pending-comments.json` (worktree-local, so the queue survives reloads, cannot mix across builders, and dies with `afx cleanup`; the file is git-invisible via a managed block the extension appends to the repo's shared `$GIT_COMMON_DIR/info/exclude`, whose `.builder-*` family glob also silences spawn scaffolding files). `ReviewQueueStore` (`review-queue/store.ts`) is the single owner of those files — every surface (inline `codev-builder-review` comment threads, the contextual panel's Code Review body, the submit/discard commands) reads through it and reacts to its `onDidChangeQueue` event; cross-window sync rides a debounced FileSystemWatcher with own-write echo suppression. Which surface the diff codelens offers is `codev.diffCodelensMode` (`forward` default preserves #789; the context menu always offers both). `Submit Review` packages the queue into one markdown message and types it into the builder PTY wrapped in bracketed-paste escapes (raw `\n` on the PTY would submit the prompt), deliberately without Enter — the human reviews and sends. The store's read + event API is the seam #1049's contextual panel renders from (see the Code Review body, #1559); #1559 retired the original status-bar `Submit Review (N)` counter in favor of the panel's buttons.
- **Running-Tower version probe (#983)**: A second preflight dimension catches the case the CLI check structurally can't — an `npm install -g` upgrade that updated the on-disk binary but left **Tower running stale in-memory code**. Tower exposes read-only `GET /api/version` (`{ version, startedAt }`, wire type `TowerVersionInfo` in `codev-types`, served from `RouteContext` so it reports the *running* process's version, not the disk binary; unauthenticated like `/health`). On each `connected` transition the extension probes it (`TowerClient.getVersion()`, returning the raw `{ status }` so the preflight distinguishes a 404 "Tower too old to report" from an unreachable Tower). Divergence fires **only on `running < installedCLI`** — the case a restart actually fixes; running-vs-extension is left to #791 (a restart can't load code that isn't installed). The toast offers a `Restart Tower` action (`afx tower stop && afx tower start`, local host only — safe to self-invoke because #991 scoped `afx tower stop` to the listening process; remote hosts get informational wording). The two async inputs (installed-CLI version, running-Tower version) are reconciled against the startup race by re-probing once the CLI check resolves. Decision/wording logic is pure + unit-tested in `preflight-core.ts` (`decideTowerStatus`, `towerDivergenceMessage`).
- **Builds of one version (#2322)**: the version alone cannot tell two local installs apart, so the same answer also carries `build` (the running process's build stamp, read once at start) and `notLive` (one line when the stamp on disk is another one, read per request). Both come from `packages/codev/src/lib/build-info.ts`, which reads `dist/build-stamp.json` (written last by the build, `scripts/build-stamp.mjs`) and never asks git. `codev --version` stays bare because the preflight above and the install checks read it; `codev doctor`, `afx status` and `afx tower status` show the commit.

- **Pull-request diffs: a second diff source on the builder stack (#2008)**: A Pull Requests row expands into the PR's changed files and opens a read-only per-file diff, merge-base ↔ **head commit**, with no checkout and no worktree. The head commit comes from the forge contract (`PRView.headRefOid`, optional: when absent the row says so and nothing is guessed from the branch name) and is fetched **by SHA** from `origin` into a Codev-owned hidden ref namespace, `refs/codev/pr/<id>/{head,base}` (`src/pr-refs.ts`), so no forge ref layout (`refs/pull/N/head`, `refs/merge-requests/N/head`) appears in extension code; refs are pruned once the PR leaves a *successful* PR list (never on a forge outage). The builder pieces are generalised, not forked: `planResources(…, 'head')` makes the right side a git blob; `BuilderDiffCache.getPullRequestDiff` (60s TTL, one Tower forge read per miss, in-flight dedupe) shares the decoration map; `ChangedFileTreeItem` is the row presentation both sources extend. **A PR is not a builder, and the isolation is structural:** a PR diff is never registered in the diff-inject registry, which is what every builder-only surface keys off (forward lenses, comment ranges, review queue, `builder-active`), and both of its sides are `codev-diff:` URIs, never worktree `file:` paths. Every PR side URI carries `pr` + `side` in its query, so a document's identity (PR, commit, path, side) is recoverable from the URI alone (`diff-query.ts` `decodePullRequestDiffUri`); navigation, the Pull Requests auto-reveal and the `codev.activeTabIsPullRequestDiff` context key all read it from the active tab, and lane 2 (review comments) is meant to anchor on it.
- **Review-comment composer ownership — two surfaces, two owners (#1552)**: The two review-comment composers differ in who owns the *draft*, which decides what a remote (Stream Deck) driver can do to it. The **artifact-canvas** composer (spec/plan, `overlays/CommentComposer.tsx`) is our own React component holding the draft in local state — cancel unmounts it and destroys the draft, so the canvas composer verbs (`composer-open-or-submit` / `composer-cancel`) are **view-scoped** (they act regardless of editor focus). The **builder-diff review box** (`comments/builder-review.ts`) is VS Code's **native Comments widget**: the extension opens it via `workbench.action.addComment` (which focuses the reply input but returns **no thread handle**), and VS Code owns the draft. Consequence for deck "composer parity" (#1552): open and **submit** can mirror (submit via `editor.action.submitComment` — the `editor.*` id; `workbench.action.submitComment` does not exist — which is **focus-gated**, so it no-ops unless the box is the focused editor), but a dial **cancel cannot** — there is no native draft discard (`workbench.action.hideComment` only *collapses* the widget, the draft survives; `workbench.action.closeActiveEditor` closes the **host** editor). The reliable discard is the visible **Cancel button** (`codev.cancelBuilderComment`, disposing the thread VS Code hands us on click). So #1552 dropped dial-cancel (Files-dial is a defined no-op) and the deck vocabulary is `open | submit | noop`; **#1560** tracks the thread-owning rework (`createCommentThread` so the extension holds the handle → dispose on cancel) that would restore a deck cancel by making the box our-owned like the canvas one. **Composer-open state (`isBuilderComposerOpen`) is keyed off THIS controller's own flag, not a "focused comment input" probe** — `plan-review.ts` registers a *second* native comment controller (`codev-review`) that also opens `commentinput-…` editors, so a focus-based probe would let a diff-review dial submit an unrelated plan/spec comment (CMAP-caught in #1552).

- **Codev Tower — cross-workspace navigation hub (#1566)**: A SEPARATE view container (`codev-tower`, view `codev.tower`), machine-scope, distinct from the workspace-scope `codev` container. It defaults to the **secondary side bar** (`viewsContainers.secondarySidebar`, a contribution point stable since VS Code 1.106 — so `engines.vscode` must stay ≥1.106; `tower-engine-guard.test.ts` enforces that and that `@types/vscode` ≤ the floor). Tower is a window-bound VS Code view reading **machine-global** Tower data: the window's existing shared `TowerClient` + the **one** shared SSE (`connectionManager.onSSEEvent`, never a second EventSource — #1211) drive a cross-workspace cache (`views/tower-cache.ts`) that fans out `listWorkspaces()` + per-workspace `getOverview(path)`, with a 300ms debounce, single-in-flight + trailing-rerun, per-workspace last-known-good on transient/empty reads, and a 20s poll fallback (activation emits no SSE, so the list must be re-polled). Attention is **consumed, never re-derived**: `deriveAttention`/`isIdleWaiting` project it, `compareAttention` is the canonical cross-client urgency order, and `formatAge` the canonical relative-age — all in `@cluesmith/codev-sdk/builder-helpers` (client UI policy, NOT `codev-types` wire contracts), shared by the Tower tree AND the contextual panel so the two can't drift. The hub stops at the workspace boundary: a row switch invokes the existing `codev.focusWorkspaceWindow` (focus-or-new-window, never replace-in-place — VS Code windows are folder-bound, so other workspaces' terminals/views are reachable only by switching to their window); activating a dormant workspace confirms the server-side `codev adopt` write first via a client `fs.existsSync(codev/)` pre-check. A one-time first-run reveal opens the hidden-by-default secondary side bar for discovery (globalState-gated, #1144 tier policy).
- **Codev Cockpit — one hierarchy over the fleet (#1963)**: A third activity-bar container (`codev-cockpit`, view `codev.cockpit`, placed directly below `codev`) whose `CockpitProvider` (`views/cockpit.ts`) renders Tower → workspaces → architects → builders → changed files. It **reads, never fetches**: workspace rows come from `TowerFleetCache` through the row builder shared with the Tower view (`orderFleet` order, same labels and `tower-workspace-*` context values for other workspaces). Architect, builder and file rows come from **`ArchitectTreeBuilder`** (`views/architect-tree.ts`), the Agents view's row logic lifted into a class: Agents holds one (scope `''`), and the Cockpit holds one per active workspace with scope `ws:<path>|`, so tree ids never collide across workspaces (twelve `main`s), and accordion versioning and the builder → group map are per view and per workspace. **Fleet-overview retention:** `TowerFleetCache` keeps each active workspace's last overview (`getOverview(path)`), not only its attention summary. A transient fetch failure keeps the last one, and a workspace that goes dormant or leaves the list drops it. This window's workspace instead reads `OverviewCache`, as Agents does, so the two views cannot disagree. **Act/navigate rule:** only this window's workspace, and only when this window is not a builder worktree (#1809), builds rows in `act` mode. Those carry the Agents context values, so the 12 builder `view/item/context` entries are duplicated with `view == codev.cockpit` and act unchanged. Every other workspace's rows are `navigate`: `REMOTE_CONTEXT` values (`cockpit-remote-*`) that no builder or architect menu matches, and a click that runs the Tower view's `codev.tower.openWorkspace` (focus-or-new-window). The current workspace row's `cockpit-workspace-(current|parent)[-dev-start|-dev-stop|-dev-stop-other][-devurls]` context value comes from `workspaceDevSlot`, extracted from `WorkspaceProvider`, so the two views' dev affordances cannot disagree. The worktree config behind it is **held**: it is fetched once per workspace path and dropped only on `codev-config-updated`, a connection-state change or a path change, never per fleet tick. `views/cockpit-menu-map.ts` is the checked-in oracle mapping every source-view menu entry, row click and welcome to its Cockpit placement, and `cockpit-menu-parity.test.ts` fails on any unmapped or drifted entry. The agent-cycle keys follow the Cockpit's rendered order only while it is visible, Agents is not, and it has acting rows (`agentCycleRoster`).
- **Work and Attention panels — one set of React views, two hosts (#1963)**: The dashboard's Work and Attention views live once, in `packages/workspace-views`, which both `apps/web` and `apps/vscode` bundle (`one-copy.test.ts` fails on a second copy). It extends the artifact-canvas precedent: **the package does no I/O.** Every read and action goes through a **host adapter** (`host.ts`: `WorkViewHost`, `DecisionsViewHost`). An optional action renders its control only when the host provides it, so no host shows a dead button, and dashboard-only pieces (Open Files & Shells, the file panel, the tip banner) are **slots** only the dashboard passes. Theme is the `--codev-wv-*` tokens: the dashboard keeps its defaults, and VS Code maps every token to a `--vscode-*` variable (`workspace-views/webview/vscode-theme.css`, held complete by `workspace-views-theme.test.ts`). In VS Code each view is a **single-instance, retained editor-area `WebviewPanel`** (`workspace-views/single-panel.ts`: reveal instead of recreate, serializer restore, observable visibility). VS Code revives a restored panel only when its tab is shown, so `show()` with no live panel first looks for a restored tab of its kind (`TabInputWebview.viewType` carries the internal `mainThreadWebview-` prefix): the new panel opens in that tab's group and the restored tab is closed after it, so a reload never leaves two. **Its webview never contacts Tower:** the CSP is `default-src 'none'` with no `connect-src` (`panel-template.ts`); each panel carries its bundle **inline** (`<script nonce>` and a `<style>`, read once from `dist/webview/`; `localResourceRoots: []`; `script-src` the nonce only, `style-src 'unsafe-inline'` for the style attributes in a decision's Markdown), because Codev IDE 1.138's webview host cannot deliver a webview's files (cluesmith/codev-ide#67), and `inlineScriptText`/`inlineStyleText` escape `</script`, `<!--` and `</style` (the bundle tests fail if a rewrite lands anywhere but a string, regex, untagged template or comment, `escape-contexts.ts`); and `vscode-theme.css` states VS Code 1.147's webview defaults for every element whose default differs on that IDE's older, unlayered host page (`code`, `a code`, `pre code`, `p > a`, `kbd`, `video`, the body's `overscroll-behavior-x`; the old page left `code` white on white in High Contrast Light), so the panels render the same on every host; a lint rule and a source test ban `fetch`/XHR/WebSocket/EventSource in the webview and package sources; and every request is a typed message (`messages.ts`, an `is*Message` guard on everything inbound) that the host answers with `ConnectionManager`'s client, so the Tower key never enters a webview. **Decisions** keeps the shared `useDecisions` hook as its poll's only owner (one host Tower call per webview `decisions/read`). The host relays the panel's own visibility, because a retained, hidden webview still reports `visible`. Refusals keep their `{ code, message }` through the SDK's `requestPreservingBody`, and workspace images come back as bytes (`requestBinary`) shown as object URLs. **Work is pushed:** the host posts `OverviewCache` data with the connection state (`workOverviewState`: loading, then last-known-good under a not-connected notice), adds no poll, and the panel counts toward `OverviewRefreshGate` as the sidebar views do. **Links are the host's** in both: only http(s) goes to `openExternal`, and a workspace file opens only when `resolveWorkspaceFile` (canonical `realpath` both sides, then `path.relative`, never a string prefix) puts it inside the workspace. Availability (`availability.ts`) is read from the window's folders (`detectWorkspacePath()`), never from the connection manager, because a reload's serializer runs before `initialize()`.
- **Arrange Cockpit — the editor layout (#1963)**: `cockpit/arrange.ts` arranges the editor area as the `main` architect | (Work over Attention). It rests on a layout spike (plan 1963, VS Code 1.147.0). `vscode.setEditorLayout` closes no editor: those of removed groups merge into the last group. An editor-area terminal moves with `show()` + `moveEditorToFirstGroup`, and a panel terminal first with `terminal.moveToEditor`; a retained webview moves with `reveal(viewColumn)`, but lands in its new group as a **preview** tab (1.147.0's `revealWebview` does not pin; `createWebviewPanel` does), which the next file opened in that group would replace, closing the panel. So arrange keeps any panel left as a preview (`workbench.action.keepEditor` on the panel, focused and confirmed active first). The **order** is the load-bearing part. Moving a group's only editor closes the group (`closeEmptyGroups`) and renumbers the groups after it, so the three are placed in column order *before* the layout call: architect into group 1, Work into 2, Attention into 3. With no architect placed and only the Cockpit's panels in group 1 (counted by tab, so a restored panel tab not yet revived counts), an empty group is first opened to its left. The layout is applied last, then Attention is re-revealed over the editors merged behind it. Every move is awaited against the tab model with a bound, and the active-editor commands run only once the architect is confirmed active, so arrange never moves an editor it has not confirmed. The architect resolves through `openResolvedArchitect` (#1497, no substitute). Its tab is found by label, since the tab API gives a terminal tab no identity and showing a panel terminal leaves the editor area's active tab unchanged; so when any other terminal carries the architect's name (`Terminal.name` follows renames and title changes), arrange stops before moving an editor and says so. A terminal just disposed stays in `vscode.window.terminals` until the renderer confirms it closed, so a namesake gets the settle bound to go first (the terminal manager disposes a stale-session architect and opens a fresh one under the same name). The automatic arrange reads the roster quietly: with Tower down it logs instead of showing an error toast. The `codev.terminalPosition` override is a `position` argument to `TerminalManager.openArchitect` that only arrange passes. `cockpit/auto-arrange.ts` arranges on the first Cockpit show per window session (checked at creation and on visibility change), held until the first connection attempt has finished. It is skipped with `codev.cockpit.autoArrange` off and in builder-worktree or no-workspace windows. A global-state flag gates the one-time notice, set when the notice is shown. The manual command calls the arranger directly, so it can never show that notice.
- **Hover reading aid draws in a separate layer, never in the body (#1802)**: the canvas body is imperatively owned (cards, composer host and `data-line` anchoring depend on its exact DOM), so the hover highlight never wraps words or writes inside it. `useHoverWordHighlight` appends one `position: fixed; z-index: -1` layer to the canvas root, which is `isolation: isolate`; that paints the shapes above the root's background but behind in-flow text, cards, the composer and every fixed overlay. Words are resolved per animation frame with `caretPositionFromPoint`/`caretRangeFromPoint` + `Intl.Segmenter` and drawn from `Range.getClientRects()` in client coordinates, so a capture-phase document `scroll` listener re-resolves under a still pointer in both reading modes. Style vocabulary (`none | word | wordLine | wordLineParagraph | line | lineParagraph`, default `lineParagraph`) and cursor (`arrow | iBeam | hand`) are canvas props; VS Code bootstraps them as `#root` data attributes from `codev.markdownPreview.hoverHighlight` / `readingCursor` (same path as `data-reading-mode`), and the host's `reading-aids.ts` vocabulary is compile-checked against the canvas types. Dark themes get stronger line/paragraph strengths in the VS Code template via `body.vscode-dark` and `body.vscode-high-contrast:not(.vscode-high-contrast-light)`; the `:not` clause is required because the webview preamble also stamps plain `vscode-high-contrast` on light high-contrast themes.

## Repository Dual Nature

This repository has a unique dual structure:

### 1. `codev/` - Our Instance (Self-Hosted Development)
This is where the Codev project uses Codev to develop itself:
- **Purpose**: Development of Codev features using Codev methodology
- **Contains**:
  - `specs/` - Feature specifications for Codev itself
  - `plans/` - Implementation plans for Codev features
  - `reviews/` - Lessons learned from Codev development
  - `resources/` - Reference materials (this file, testing-guide.md, lessons-learned.md, etc.)
  - `protocols/` - Working copies of protocols for development
  - `agents/` - Agent definitions (canonical location)
  - `roles/` - Role definitions for architect-builder pattern
  - `templates/` - HTML templates for Agent Farm (`afx`) dashboard and annotation viewer
  - Note: Shell command configuration is in `.codev/config.json` at the project root

**Example**: `codev/specs/0001-test-infrastructure.md` documents the test infrastructure feature we built for Codev.

### 2. `codev-skeleton/` - Template for Other Projects
This is what gets distributed to users when they install Codev:
- **Purpose**: Clean template for new Codev installations
- **Contains**:
  - `protocols/` - Protocol definitions (SPIR, ASPIR, AIR, BUGFIX, MAINTAIN, EXPERIMENT, RELEASE)
  - `specs/` - Empty directory (users create their own)
  - `plans/` - Empty directory (users create their own)
  - `reviews/` - Empty directory (users create their own)
  - `resources/` - Empty directory (users add their own)
  - `agents/` - Agent definitions (copied during installation)
  - `roles/` - Role definitions for architect and builder
  - `templates/` - HTML templates for Agent Farm (`afx`) dashboard UI
  - Note: Shell command configuration is in `.codev/config.json` at the project root

**Key Distinction**: `codev-skeleton/` provides templates for other projects to use when they install Codev. Our own `codev/` directory has nearly identical structure but contains our actual specs, plans, and reviews. The skeleton's empty placeholder directories become populated with real content in each project that adopts Codev.

### 3. `packages/codev/` - The npm Package
This is the `@cluesmith/codev` npm package containing all CLI tools:
- **Purpose**: Published npm package with codev, afx, consult, team, and porch CLIs
- **Contains**:
  - `src/` - TypeScript source code
  - `src/agent-farm/` - Agent Farm orchestration (afx command)
  - `src/commands/` - codev subcommands (init, adopt, doctor, update, eject, tower)
  - `src/commands/consult/` - Multi-agent consultation (consult command)
  - `bin/` - CLI entry points (codev.js, afx.js, af.js (deprecated alias), consult.js, team.js, porch.js)
  - `skeleton/` - Embedded copy of codev-skeleton (built during `npm run build`)
  - `templates/` - HTML templates for Agent Farm (`afx`) dashboard and annotator
  - `dist/` - Compiled JavaScript

**Key Distinction**: packages/codev is the published npm package; codev-skeleton/ is the template embedded within it.

**Note on skeleton/**: During `npm run build`, the codev-skeleton/ directory is copied into packages/codev/skeleton/. This embedded skeleton is what gets installed when users run `codev init`. Local files in a user's codev/ directory take precedence over the embedded skeleton.

## Complete Directory Structure

```
codev/                                  # Project root (pnpm monorepo)
├── packages/sdk/                       # @cluesmith/codev-sdk (client SDK for Tower)
│   └── src/
│       ├── tower-client.ts             # TowerClient class (injected auth + fetch)
│       ├── node/local-key.ts           # Node-only read-only key adapter (/node subpath)
├── packages/core/                      # @cluesmith/codev-core (server-side runtime)
│   └── src/
│       ├── auth.ts                     # readLocalKey() + ensureLocalKey() (issuance)
│       ├── workspace.ts               # encodeWorkspacePath() / decodeWorkspacePath()
│       ├── constants.ts               # DEFAULT_TOWER_PORT, AGENT_FARM_DIR
│       └── escape-buffer.ts           # EscapeBuffer (ANSI sequence buffering)
├── packages/types/                     # @cluesmith/codev-types (shared interfaces)
│   └── src/
│       ├── websocket.ts               # FRAME_CONTROL, FRAME_DATA, ControlMessage
│       ├── sse.ts                     # SSEEventType, SSENotification
│       └── api.ts                     # DashboardState, OverviewData, TeamApiResponse, etc.
├── packages/config/                    # @cluesmith/codev-config (shared tsconfig)
│   └── tsconfig.base.json
├── apps/web/                           # @cluesmith/codev-web (React SPA; end-user surface)
│   └── src/                           # React 19 + Vite 6 + xterm.js + Recharts
├── apps/vscode/                        # VS Code extension (Marketplace: cluesmith.codev-vscode; end-user surface)
│   └── src/
│       ├── extension.ts               # Activation, command/view registration
│       ├── connection-manager.ts      # Singleton wrapping TowerClient
│       ├── auth-wrapper.ts            # SecretStorage + readLocalKey()
│       ├── workspace-detector.ts      # Traverse to .codev/ or codev/
│       ├── sse-client.ts             # SSE with heartbeat filtering
│       ├── tower-starter.ts          # Auto-start Tower as detached process
│       ├── terminal-adapter.ts       # Pseudoterminal ↔ WebSocket binary protocol
│       ├── terminal-manager.ts       # WebSocket pool, editor layout
│       ├── review-decorations.ts     # REVIEW(...) line highlighting
│       ├── commands/                 # spawn, send, approve, cleanup, tunnel, cron, review
│       └── views/                    # TreeView providers (7 sidebar sections)
├── packages/codev/                     # @cluesmith/codev npm package
│   ├── src/                            # TypeScript source code
│   │   ├── cli.ts                      # Main CLI entry point
│   │   ├── commands/                   # codev subcommands
│   │   │   ├── init.ts                 # codev init
│   │   │   ├── adopt.ts                # codev adopt
│   │   │   ├── doctor.ts               # codev doctor
│   │   │   ├── update.ts               # codev update
│   │   │   ├── generate-image.ts       # codev generate-image
│   │   │   └── consult/                # consult command
│   │   │       └── index.ts            # Multi-agent consultation
│   │   ├── agent-farm/                 # afx subcommands
│   │   │   ├── cli.ts                  # afx CLI entry point
│   │   │   ├── index.ts                # Core orchestration
│   │   │   ├── state.ts                # SQLite state management
│   │   │   ├── types.ts                # Type definitions
│   │   │   ├── commands/               # afx CLI commands
│   │   │   │   ├── start.ts            # Start Tower workspace
│   │   │   │   ├── stop.ts             # Stop all processes
│   │   │   │   ├── spawn.ts            # Spawn builder
│   │   │   │   ├── spawn-worktree.ts   # Create git worktree for spawn
│   │   │   │   ├── spawn-roles.ts      # Role prompt injection for spawn
│   │   │   │   ├── status.ts           # Show status
│   │   │   │   ├── cleanup.ts          # Clean up builder
│   │   │   │   ├── open.ts             # File annotation viewer
│   │   │   │   ├── send.ts             # Send message to builder
│   │   │   │   ├── rename.ts           # Rename builder
│   │   │   │   ├── bench.ts            # Consultation benchmarking (afx bench)
│   │   │   │   ├── attach.ts           # Attach directly to shellper session
│   │   │   │   ├── architect.ts        # Architect session management
│   │   │   │   ├── shell.ts            # Shell session management
│   │   │   │   ├── tower.ts            # Tower daemon control (start/stop)
│   │   │   │   ├── tower-cloud.ts      # Cloud tunnel management
│   │   │   │   ├── cron.ts             # Scheduled task management
│   │   │   │   ├── team.ts             # Team operations (deprecated; use `team` CLI)
│   │   │   │   ├── team-update.ts      # Team activity aggregation
│   │   │   │   └── db.ts               # SQLite database commands
│   │   │   ├── servers/                # Web servers (Spec 0105 decomposition)
│   │   │   │   ├── tower-server.ts     # Orchestrator: HTTP/WS server creation, subsystem init, shutdown
│   │   │   │   ├── tower-routes.ts     # HTTP route handlers (~30 routes)
│   │   │   │   ├── tower-instances.ts  # Project lifecycle (launch, getInstances, stop)
│   │   │   │   ├── tower-terminals.ts  # Terminal session CRUD, reconciliation, gate watcher
│   │   │   │   ├── tower-websocket.ts  # WebSocket upgrade routing, WS↔PTY frame bridging
│   │   │   │   ├── tower-utils.ts      # Rate limiting, path utils, MIME types, buildArchitectArgs()
│   │   │   │   ├── tower-types.ts      # Shared TypeScript interfaces
│   │   │   │   ├── tower-tunnel.ts     # Cloud tunnel client lifecycle
│   │   │   │   ├── overview.ts         # Work view data aggregation (Spec 0126)
│   │   │   │   └── statistics.ts       # Statistics aggregation service (Spec 456)
│   │   │   ├── db/                     # SQLite database layer
│   │   │   │   ├── index.ts            # Database operations
│   │   │   │   ├── schema.ts           # Table definitions
│   │   │   │   └── migrate.ts          # JSON → SQLite migration
│   │   │   └── __tests__/              # Vitest unit tests
│   │   └── lib/                        # Shared library code
│   │       ├── tower-client.ts         # CLI composition of @cluesmith/codev-sdk (injects local-key auth)
│   │       └── templates.ts            # Template file handling
│   ├── bin/                            # CLI entry points
│   │   ├── codev.js                    # codev command
│   │   ├── afx.js                      # afx command (af.js deprecated, redirects)
│   │   ├── af.js                       # Deprecated; redirects to afx
│   │   ├── consult.js                  # consult command
│   │   ├── team.js                     # team command
│   │   ├── porch.js                    # porch command
│   │   └── generate-image.js           # generate-image command
│   ├── dashboard-dist/                 # Dashboard build output (copied from apps/web/dist)
│   ├── skeleton/                       # Embedded codev-skeleton (built)
│   ├── templates/                      # HTML templates
│   │   ├── tower.html                  # Multi-project overview
│   │   ├── open.html                   # File viewer with image support
│   │   └── 3d-viewer.html             # STL/3MF 3D model viewer
│   ├── dist/                           # Compiled JavaScript
│   ├── package.json                    # npm package config
│   └── tsconfig.json                   # TypeScript configuration
├── .codev/config.json                      # Shell command configuration (project root)
├── codev/                              # Our self-hosted instance
│   ├── roles/                          # Role definitions
│   │   ├── architect.md                # Architect role and commands
│   │   └── builder.md                  # Builder role and status lifecycle
│   ├── templates/                      # Document templates
│   │   └── pr-overview.md              # PR description template
│   ├── protocols/                      # Working copies for development
│   │   ├── spir/                       # Multi-phase with consultation
│   │   │   ├── protocol.md
│   │   │   ├── protocol.json
│   │   │   ├── builder-prompt.md
│   │   │   ├── templates/
│   │   │   ├── prompts/
│   │   │   └── consult-types/
│   │   ├── aspir/                      # Autonomous SPIR (no human gates)
│   │   ├── air/                        # Autonomous Implement & Review
│   │   ├── bugfix/                     # GitHub Issue-driven fixes
│   │   ├── experiment/                 # Disciplined experimentation
│   │   ├── release/                    # Version release procedure
│   │   ├── spike/                      # Time-boxed research
│   │   ├── maintain/                   # Codebase maintenance
│   │   └── protocol-schema.json        # JSON schema for protocol.json files
│   ├── specs/                          # Our feature specifications
│   ├── plans/                          # Our implementation plans
│   ├── reviews/                        # Our lessons learned
│   ├── resources/                      # Reference materials
│   │   ├── arch.md                     # This file
│   │   └── llms.txt                    # LLM-friendly documentation
│   └── projects/                       # Active project state (managed by porch)
├── codev-skeleton/                     # Template for distribution
│   ├── roles/                          # Role definitions
│   │   ├── architect.md
│   │   └── builder.md
│   ├── templates/                      # Document templates (CLAUDE.md, arch.md, etc.)
│   ├── protocols/                      # Protocol definitions
│   │   ├── spir/
│   │   ├── aspir/
│   │   ├── air/
│   │   ├── bugfix/
│   │   ├── experiment/
│   │   ├── spike/
│   │   └── maintain/
│   ├── specs/                          # Empty (placeholder)
│   ├── plans/                          # Empty (placeholder)
│   ├── reviews/                        # Empty (placeholder)
│   ├── resources/                      # Empty (placeholder)
│   └── agents/                         # Agent templates
├── .agent-farm/                        # Project-scoped state (gitignored)
│   └── state.db                        # SQLite database for architect/builder/util status
├── ~/.agent-farm/                      # Global registry (user home)
│   └── global.db                       # SQLite database for terminal sessions and workspace metadata
├── .claude/                            # Claude Code-specific directory
│   └── agents/                         # Agents for Claude Code
├── tests/                              # Test infrastructure
│   ├── lib/                            # Vendored bats frameworks
│   ├── helpers/                        # Test utilities
│   ├── fixtures/                       # Test data
│   └── *.bats                          # Test files
├── scripts/                            # Utility scripts
│   ├── run-tests.sh                    # Fast tests
│   ├── run-integration-tests.sh        # All tests
│   └── install-hooks.sh                # Install git hooks
├── hooks/                              # Git hook templates
│   └── pre-commit                      # Pre-commit hook
├── examples/                           # Example projects
├── docs/                               # Additional documentation
├── AGENTS.md                           # Universal AI agent instructions
├── CLAUDE.md                           # Claude Code-specific
├── INSTALL.md                          # Installation instructions
├── README.md                           # Project overview
└── LICENSE                             # MIT license
```

## Core Components

### 1. Development Protocols

#### SPIR Protocol (`codev/protocols/spir/`)
**Purpose**: Multi-phase development with multi-agent consultation

**Phases**:
1. **Specify** - Define requirements with multi-agent review
2. **Plan** - Break work into phases with multi-agent review
3. **IDE Loop** (per phase):
   - **Implement** - Build the code
   - **Defend** - Write comprehensive tests
   - **Evaluate** - Verify requirements and get approval
4. **Review** - Document lessons learned with multi-agent consultation

**Key Features**:
- Multi-agent consultation: one round on the spec, one on the plan, none per plan phase unless configured, up to three on the PR, then the architect's integration review (#2152)
- Default models: Gemini 3 Pro + GPT-5
- Multiple user approval points
- Comprehensive documentation requirements
- Suitable for complex features (>300 lines)

**Files**:
- `protocol.md` - Complete protocol specification
- `templates/spec.md` - Specification template
- `templates/plan.md` - Planning template
- `templates/review.md` - Review template

#### BUGFIX Protocol (`codev/protocols/bugfix/`)
**Purpose**: Lightweight protocol for minor bugfixes using GitHub Issues

**Workflow**:
1. **Identify** - Architect identifies issue #N
2. **Spawn** - `afx spawn N --protocol bugfix` creates worktree and notifies issue
3. **Fix** - Builder investigates, fixes, writes regression test
4. **Review** - Builder runs CMAP, creates PR
5. **Merge** - Architect reviews, builder merges
6. **Cleanup** - `afx cleanup --issue N` removes worktree

**Key Features**:
- No spec/plan documents required
- GitHub Issue is the source of truth
- CMAP review at PR stage only (lighter than SPIR)
- Branch naming: `builder/bugfix-<N>-<slug>`
- Worktree: `.builders/bugfix-<N>/`

**Selection Criteria**:
- Use BUGFIX for: Clear bugs, isolated to single module, < 300 LOC fix
- Escalate to SPIR when: Architectural changes needed, > 300 LOC, multiple stakeholders

**Files**:
- `protocol.md` - Complete protocol specification

### 2. Protocol Import

#### Protocol Import Command

The `codev import` command provides AI-assisted import of protocol improvements from other codev projects, replacing the older agent-based approach.

**Usage**:
```bash
# Import from local directory
codev import /path/to/other-project

# Import from GitHub
codev import github:owner/repo
codev import https://github.com/owner/repo
```

**How it works**:
1. Fetches the source codev/ directory (local path or GitHub clone)
2. Spawns an interactive Claude session with source and target context
3. Claude analyzes differences and recommends imports
4. User interactively approves/rejects each suggested change
5. Claude makes approved edits to local codev/ files

**Focus areas**:
- Protocol improvements (new phases, better documentation)
- Lessons learned from other projects
- Architectural patterns and documentation structure
- New protocols not in your installation

**Requirements**:
- Claude CLI (`npm install -g @anthropic-ai/claude-code`)
- git (for GitHub imports)

### 3. Agent-Farm CLI (Orchestration Engine)

**Location**: `packages/codev/src/agent-farm/`

**Purpose**: TypeScript-based multi-agent orchestration for the architect-builder pattern

**Architecture**:
- **Single canonical implementation** - All bash scripts deleted, TypeScript is the source of truth
- **Thin wrapper invocation** - `afx` command from npm package (installed globally)
- **Project-scoped state** - `.agent-farm/state.db` (SQLite) tracks current session
- **Global registry** — `~/.agent-farm/global.db` (SQLite) tracks workspace registrations and session metadata across projects

#### CLI Commands

```bash
# afx command is installed globally via: npm install -g @cluesmith/codev

# Starting/stopping
afx workspace start            # Start workspace
afx workspace stop             # Stop all agent-farm processes

# Managing builders
afx spawn 3 --protocol spir              # Spawn builder (strict mode, default)
afx spawn 3 --protocol spir --soft       # Soft mode - AI follows protocol, you verify compliance
afx spawn 42 --protocol bugfix           # Spawn builder for GitHub issue (BUGFIX protocol)
afx status                     # Check all agent status
afx cleanup -p 3               # Remove a finished builder (keeps it, naming why, otherwise)
afx cleanup -p 3 --force       # Waive only the merged-PR check
afx cleanup --issue 42         # The same, for a bugfix builder; the remote branch is never deleted
afx hold 3 --reason "..."      # Keep a worktree through cleanup until afx unhold

# Utilities
afx util                       # Open a utility shell terminal
afx shell                      # Alias for util
afx open src/file.ts           # Open file annotation viewer

# Communication
afx send 0003 "Check the tests"        # Send message to builder 0003
afx send --all "Stop and report"       # Broadcast to all builders
afx send architect "Need help"         # Builder sends to architect (from worktree)
afx send 0003 "msg" --file diff.txt    # Include file content
afx send 0003 "msg" --interrupt        # Send Ctrl+C first
afx send 0003 "msg" --raw              # Skip structured formatting

# Direct CLI access (v1.5.0+)
afx architect                  # Start/attach to architect session
afx architect "initial prompt" # With initial prompt

# Remote access (v1.5.2+)
afx tunnel                     # Show SSH command for remote access
afx workspace start --remote user@host  # Start on remote machine with tunnel

# Port management (multi-project support)
afx ports list                 # List workspace registrations (historical; port blocks removed in Spec 0098)
afx ports cleanup              # Remove stale allocations

# Database inspection
afx db dump                    # Dump state database
afx db query "SQL"             # Run SQL query
afx db reset                   # Reset state database
afx db stats                   # Show database statistics

# One agent on another command (launch profiles, Spec 2178)
afx profiles                   # What this workspace can start an agent on
afx workspace add-architect --name review --profile opus
afx spawn 3 --protocol spir --profile codex
```

#### Configuration (`.codev/config.json`)

```json
{
  "shell": {
    "architect": "claude --model opus",
    "builder": ["claude", "--model", "sonnet"],
    "shell": "bash"
  },
  "templates": {
    "dir": "codev/templates"
  },
  "roles": {
    "dir": "codev/roles"
  }
}
```

**Configuration Hierarchy**: CLI args > .codev/config.json > Defaults

**Features**:
- Commands can be strings OR arrays (arrays avoid shell-escaping issues)
- Environment variables expanded at runtime (`${VAR}` and `$VAR` syntax)
- CLI overrides: `--architect-cmd`, `--builder-cmd`, `--shell-cmd`
- Early validation: on startup, verify commands exist and directories resolve

#### Global Registry (`~/.agent-farm/global.db`)

**Purpose**: Cross-workspace coordination -- tracks workspace metadata and terminal sessions for Tower

See the [Port System](#port-system) section above for details on the global registry schema and how it evolved from per-project port blocks to workspace/session tracking.

#### Role Files

**Location**: `codev/roles/`

**architect.md** - Comprehensive architect role:
- Responsibilities: decompose work, spawn builders, monitor progress, review and integrate
- Execution strategy: Modified SPIR with delegation
- Communication patterns with builders
- Full `afx` command reference

**builder.md** - Builder role with status lifecycle:
- Status definitions: spawning, implementing, blocked, pr, complete
- Working in isolated git worktrees
- When and how to report blocked status
- Deliverables and constraints

#### Global CLI Commands

The `afx`, `consult`, `codev`, `team`, and `porch` commands are installed globally via `npm install -g @cluesmith/codev` and work from any directory. No aliases or local scripts needed.

### 4. Test Infrastructure

**Framework**: Vitest (unit/integration) + Playwright (E2E browser tests)

**Location**:
- Unit tests: `packages/codev/src/__tests__/`
- E2E tests: `packages/codev/tests/e2e/`
- Config: `packages/codev/vitest.config.ts`, `packages/codev/vitest.cli.config.ts`, `packages/codev/vitest.e2e.config.ts`

**Running Tests**:
```bash
cd packages/codev
npm test                     # All Vitest tests
npx playwright test          # E2E browser tests
```

See `codev/resources/testing-guide.md` for Playwright patterns and Tower regression prevention.

### 5. Porch (Protocol Orchestrator)

**Location**: `packages/codev/src/commands/porch/`

**Purpose**: Porch is a stateless planner that drives SPIR, ASPIR, AIR, and BUGFIX protocols via a state machine. It does NOT spawn subprocesses or call LLM APIs — it reads state, decides the next action, and emits JSON task definitions that the Builder executes.

#### The next/done Loop

The canonical builder loop:

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│ porch next   │────→│ Builder runs │────→│ porch done   │
│ (emit tasks) │     │ tasks        │     │ (validate +  │
│              │←────│              │←────│  advance)    │
└─────────────┘     └──────────────┘     └─────────────┘
       ↕ gate_pending → STOP, wait for human approval
       ↕ complete → done
```

- **`porch next`** — Reads `status.yaml` + filesystem, returns a `PorchNextResponse` with status (`tasks`, `gate_pending`, `complete`, `error`) and an array of `PorchTask` objects (subject, description, sequential flag). No side effects except reading state.
- **`porch done`** — Signals task completion, runs checks (npm test/build), records reviews, advances state machine.
- **`porch status`** — Shows current state and prescriptive next steps.
- **`porch skip-phase <id> <plan-phase> --reason "..." --a-human-explicitly-approved-this`** — Drops one unbuilt plan phase from an approved plan (#1900). `plan_phases` is snapshotted into `status.yaml` on entering `implement` and never re-read, so editing the plan changes nothing. The phase becomes `skipped` with its reason; navigation (`isPlanPhaseSettled`) steps over it; skipping the last unsettled phase moves to `review`. The builder runs it after the architect relays a human's decision, same as `porch approve`.
- **`porch skip-refresh [id] --reason "..."`** — Records the owed context refresh as skipped (#1758). At a declared boundary `porch next` serves the refresh task, and it serves it again on every call until the refresh is done or skipped. It is done when porch finds the receipt `afx self-refresh` leaves as it clears: its challenge, marked consumed. Skipping is for a refresh that cannot be done, or one the architect said to pass over. The builder runs it, and the reason shows in `porch status`. `context_refreshes` records `offered_at`, then either `acknowledged_at` (done) or `skipped_at` with `skip_reason`. Records from before #1758 carry `at` and are never served again.
- **`porch approve <id> <gate> --a-human-explicitly-approved-this`** — Records a human's gate decision. The builder runs it after the architect relays the decision. (`porch run` was removed; strict-mode builders loop `porch next` → execute → `porch done` themselves.)

#### State: `status.yaml`

State lives in `codev/projects/<id>-<name>/status.yaml` (atomic writes via tmp + fsync + rename).

Key fields:
- `phase` — Current protocol phase (specify, plan, implement, review)
- `plan_phases` / `current_plan_phase` — For phased protocols, tracks per-plan-phase progress
- `gates` — `Record<gate_name, {status: pending|approved, requested_at?, approved_at?, pr?}>`; `pr` is the PR the gate decides, stamped from the last `pr_history` entry by `requestGate` (`porch/gate-request.ts`), the one function every request site calls
- `iteration` — Current build-verify iteration (1-based)
- `build_complete` — Has the build finished this iteration?
- `history` — Audit trail of all iterations with review results
- `phase_since` — When the current (`phase`, `current_plan_phase`) pair began (Spec 2492). Kept in `writeState`, the one state writer: set to the write's time when the pair differs from the file being replaced (or there is none), kept otherwise. Absent in a record written before it until porch next changes the phase or plan phase (a write that keeps the pair keeps the absence); `repair.ts` writes `status.yaml` directly and leaves it as it was

Review artifacts live alongside as `<id>-<phase>-iter<N>-<model>.txt`.

**Porch's state that is never committed** sits in two folders beside `status.yaml`, each holding a `.gitignore` of `*` (adopters' own `.gitignore` has no rule for `codev/projects/`): `checks/` (failed-check logs) and `local/` (Spec 2458). `local/estimate.json` is the builder's own estimate, `{"estimate":40,"setAt":"<UTC instant>"}`, written by `porch progress [id] <percent>` (0, 10, … 100 only) and read everywhere through `lib/builder-estimate.ts` (`readEstimate`: the whole record or `null`, never throws). A write commits and pushes nothing and never touches `status.yaml`, so it is safe at any phase, after the merge task included. `keep-list.ts`'s `isPorchLocalState` makes `codev check worktree` and `afx cleanup` pass over `local/` (neither counted as work that would be lost nor copied). The readers are the overview row (`OverviewBuilder.estimate`), `afx status` (Estimate column; `estimate` / `estimateSetAt` in `--json`), the machine and Tower-to-Tower agents reads (rule `integer, max 100, step 10`), and the builder → architect header (Message Delivery, below). The phase-computed `progress` stays on the wire for older Towers and the Stream Deck, and no other surface shows it.

#### Gate Mechanics

Gates are human approval checkpoints between phases:

1. Phase build-verify completes with reviewer approvals
2. Gate status transitions: `undefined` → `pending` (with `requested_at`)
3. `porch next` detects pending gate → returns `gate_pending` status → Builder **stops and waits**
4. Human runs `porch approve <id> <gate-name>` → status becomes `approved` (with `approved_at`)
5. Next `porch next` call detects approved gate → advances to next phase

**Pre-approved artifacts**: Specs/plans with YAML frontmatter (`approved: <date>`, `validated: [models]`) auto-approve the corresponding gate, skipping build-verify for that phase.

#### Records reach the base through the PR (Spec 1229)

`status.yaml` is committed and pushed on the builder's branch at every state change, so it reaches the base branch only inside the PR's merge. The rule that follows: **nothing a merge needs is written after it.**

- **Merge last.** After the merge-deciding gate is approved, `porch next` writes the final record (`protocol complete`, or SPIR/ASPIR's `verified`) and pushes it. Only then does it hand the merge task (`porch/merge-task.ts`). The task names the PR and the head SHA, and it is refused while the local head, the push remote's tip and the forge's `headRefOid` disagree. The `pr-merge` presets bind the head through `CODEV_PR_HEAD_SHA` (GitHub `--match-head-commit`, GitLab `--sha`, Gitea `head_commit_id` through `tea api`). A project whose PR already reads merged gets `complete` and no task. A concept porch hands a person to run (this `pr-merge`, the repair's `pr-create`) is printed as `codev forge <concept>` with the caller's own `CODEV_*` inputs only (`commands/forge.ts`). That command reads the forge configuration inside the process and runs the concept through `executeForgeCommandDetailed`, porch's own path, passing output and exit code through. No configured value is ever printed: every non-concept forge key becomes a `CODEV_*` variable, an adopter's key may hold a token, and the printed text reaches the terminal, Tower's state and logs.
- **SPIR/ASPIR verify before the merge.** `verify` is the builder showing the PR's head running. The human's `verify-approval` is requested only when `context.verify_ask_reason` is set (`porch verify <id> --ask`). Otherwise `porch done` writes `phase: verified` and `verify_skip_reason: not requested` in one commit and never touches the gate. `porch/verify-outcome.ts` answers every verify question for status, next, done, approve and verify.
- **Post-merge facts are read, never stored.** `porch done --merged` writes nothing. A write made after the PR reads merged still lands on the branch, and `porch/post-merge-notice.ts` says on stderr that the write will not reach the base. Merged, closed and deployed are read from the forge.
- **Readers judge a gate by its PR.** `lib/pr-state.ts` (pure) holds the display rule. A pending, requested gate is waiting unless a successful forge read says its PR is closed, or merged with the gate ending at the merge. A `pr` gate always ends at the merge. Any other gate ends only if it was requested at least 5 min before `mergedAt`. A failed read is shown as `PR state not checked: <reason>`, never hidden. `lib/pr-state-read.ts` is the one bounded, never-throwing `pr-view` read. `porch pending`, `porch status`, the overview, `afx status`, the machine read, the builder card and the attention list all apply the same rule.
- **Where a write may land** (`porch/git-target.ts`, `resolveWriteTarget`). Before any write, porch refuses the following, and writes nothing:
  - a detached HEAD;
  - a checkout with no remote;
  - a checkout where no remote records a default branch (the refusal prints the offline `git symbolic-ref` fix and the online `set-head` fix);
  - a branch that is a default branch recorded by any remote;
  - a push remote of `.`.
  It pushes to the branch's push remote by git's precedence (`pushRemote`, `pushDefault`, `branch.<b>.remote`, `origin`). It passes `-u` only when `<b>@{upstream}` does not resolve, so a fork's upstream is never rewritten.
- **Tests and real IO.** Under vitest, porch's git calls and forge reads are off unless `CODEV_PORCH_TEST_REAL_IO=1` (`lib/real-io.ts`). Every git-effect test sets it and runs against temporary bare remotes. The fake forge for those tests is `__tests__/helpers/scratch-forge.ts`.
- **`porch repair [--apply]`** (`porch/repair.ts`) is the one path for records stranded before this rule existed. The dry run reads and fetches only. It either restores the newest branch record byte for byte, finishes one that holds no open ask, or writes a `verified` record with `context.repair`. Anything it cannot tie to exactly one merged PR, or whose verify may still be under way, is left alone and listed with the reason. `--apply` runs only on a clean branch at the base's live tip. It makes one commit, pushes, and prints the `pr-create` command for a human to run.

#### Build-Verify Cycle

For most phases, porch runs an iterative build-verify loop:

1. Emit build task (write spec, implement code, etc.)
2. Run checks (npm test, npm build — defined per-phase in protocol.json)
3. Run 3-way consultation (parallel `consult` commands with `--output` flags)
4. Parse verdicts via `verdict.ts` (scans backward for `VERDICT:` line; defaults to `REQUEST_CHANGES` if not found)
5. If all approve → advance. If not → rebuttal task; once the builder has answered, a new round below the phase's round limit (`max_iterations`, or config `porch.maxIterations.<protocol>.<phase>`), and at the limit the gate is requested (or the phase moves on) with the verdicts named, never "approved" (#2085)

A verify block marked `opt_in` (SPIR/ASPIR's per-plan-phase `impl` review, #2152) resolves to "none" unless config names its type in `porch.consultation.byProtocol.<p>.modelsByType` or `modelsByType`. The mark binds only projects whose `status.yaml` has `opt_in_reviews: true`, which `porch init` writes when the protocol carries it; a project without the field keeps its review per plan phase for life, so the shape never changes mid-step. `resolveVerifyLanes` (porch/config.ts) is the one place `next`, `done` and `status` ask. SPIR/ASPIR ship one spec round, one plan round, no review per plan phase and up to three PR rounds.

#### Builder / Enforcer / Worker Layering

Three layers exist because each addresses a concrete failure mode:

| Layer | Component | Why it exists |
|-------|-----------|---------------|
| **Builder** | Claude (in worktree) | Porch was a terrible conversational interface — the Builder provides human-visible progress |
| **Enforcer** | Porch (state machine) | Claude drifts without deterministic constraints — implements everything in one shot, skips reviews |
| **Worker** | `claude --print` / SDK | `--print` mode was crippled (no tools, silent failures) — needed proper tool execution |

#### Key Files

| File | Purpose |
|------|---------|
| `porch/next.ts` | Pure planner — reads state, emits JSON tasks |
| `porch/state.ts` | State management (read/write status.yaml) |
| `porch/protocol.ts` | Protocol loading and phase navigation |
| `porch/verdict.ts` | Review verdict parsing |
| `porch/plan.ts` | Plan phase extraction and advancement |
| `porch/index.ts` | CLI commands (status, init, approve) |
| `porch/types.ts` | Type definitions (ProjectState, PorchTask, etc.) |
| `porch/git-target.ts` | Where a state write may land: base guard, push remote |
| `porch/merge-task.ts` | The head-bound merge task |
| `porch/verify-outcome.ts` | SPIR/ASPIR verify: asked, outcome, status line, refusals |
| `porch/repair.ts` | `porch repair`: listing and `--apply` |
| `lib/pr-state.ts`, `lib/pr-state-read.ts` | Gate display rule; the bounded forge PR-state read |

### 6. Tower Startup Sequence

The startup ordering is critical — race conditions have caused real bugs when subsystems initialize in the wrong order.

**Canonical boot order** (from `tower-server.ts`):

| Step | Operation | Why this order |
|------|-----------|----------------|
| 1 | HTTP server binds to `localhost:port` | Single-Tower mutex + what readiness probes connect to. **Requests are held, not served, until step 9** (#1261) |
| 2 | SessionManager init + stale socket cleanup | Prepares shellper infrastructure |
| 3 | `initTerminals()` | Terminal management module ready |
| 4 | `startMailboxDrainer()` | Inbox backstop drainer ready (Spec 1313 — replaced Spec 403's `startSendBuffer()`); shutdown calls `stopMailboxDrainer()` with **no force-flush** |
| 5 | **`reconcileTerminalSessions()`** | **MUST run before step 7** — reconnects shellper sessions from previous run |
| 5a | `pruneBuilderWorktreeWorkspaces()` (#1809) | **After step 5, before step 6**: deletes `known_workspaces` / `architect` / `terminal_sessions` rows recorded under a builder worktree path, unless a session for that path is live (in-memory entry or a live `terminal_sessions` pid). Never signals a process; live strays are WARN-reported with the `afx workspace stop` remedy (the deactivate route uses the unfiltered `getAllKnownWorkspacePaths()` so that remedy works). One INFO count line per boot |
| 6 | `killOrphanedShellpers()` | **MUST run after step 5** — avoids killing sessions that were just reconnected. **MUST also stay before step 9** (#1685): it has no age guard (unlike step 10's husk sweep), so once requests are served it could reap a just-spawned session that is already in `ps` but not yet registered or socket-listening. It is time-bounded (`ORPHAN_SWEEP_TIMEOUT_MS`, 10s, cooperative cancellation) rather than deferred past readiness |
| 7 | `initInstances()` | Enables workspace API handlers — triggers dashboard polling |
| 8 | `initCron()` | Scheduler starts after instances ready |
| 9 | **`markBootComplete()`** | **Readiness gate opens** — held requests are released and Tower starts serving (#1261) |
| 10 | Husk sweep (#1227) + session-log sweep (#1238) | Maintenance: scales with disk state, so it must not gate the API |
| 11 | `initTunnel()` | Cloud tunnel connects last — a remote endpoint must never gate local readiness |
| 12 | WebSocket upgrade handler installed | Terminal connections accepted (installed at module load; not gated — see #997 barrier) |

**Known ordering bugs**:
- **Bugfix #274**: `initInstances()` before `reconcileTerminalSessions()` allowed dashboard polls to race with reconciliation, corrupting shellper sessions
- **Bugfix #341**: Killing orphaned shellpers before reconciliation killed sessions that were about to be reconnected
- **Bugfix #1261**: `initInstances()` ran last, *after* the two disk-scaling sweeps, so every `_deps`-dependent route was broken for as long as those scans took — `DELETE /api/terminals/:id` 404'd for a terminal that existed. Fixed by moving the sweeps after readiness and holding requests until step 9
- **Bugfix #1685**: `killOrphanedShellpers()` (step 6) was unbounded and silent on the zero-orphan path, so a wedged process table stalled boot here past the launcher's 30s timeout with no log trace. Bounded with a 10s cooperative-cancellation budget plus entry/duration/WARN logging. Kept at step 6 (pre-readiness) rather than deferred to step 10 with the other sweeps: unlike the husk sweep it has no age guard, so post-readiness it would race just-spawned sessions

**Defense in depth**: During startup, `getTerminalsForWorkspace()` skips on-the-fly shellper reconnection (via `_reconciling` guard) to prevent races through alternate code paths.

### 7. Message Delivery (`afx send`) — Inbox-First (Spec 1313)

**Location**: `db/mailbox.ts`, `servers/render-gate.ts`, `servers/gate-profiles.ts`, `servers/write-queue.ts`, `servers/mailbox-delivery.ts`, `servers/mailbox-wiring.ts`, `servers/cron-delivery.ts`, `commands/send.ts`, `commands/inbox.ts`, `terminal/pty-session.ts`

Spec 1313 replaced Spec 403's in-memory, timer-based, force-flushing `SendBuffer` (deleted) with an **inbox-first** pipeline. The governing invariant: a message body is **only ever written to a prompt a headless-terminal render-gate proves is empty**, so it can never fuse with a draft, a menu, a dialog, or a wrapper screen — corruption is eliminated *by construction*, not detect-and-repair. **There is no force path**: no timeout, valve, or fallback ever writes onto a non-clean screen. Any new automated message writer MUST route through this inbox+gate — never write a PTY directly.

#### How it works

1. **Persist at enqueue.** `handleSend` (`tower-routes.ts`) writes a durable `mailbox` row (`db/mailbox.ts`, agent-addressed) to `global.db` *before* the HTTP response returns. Tower crash/restart/shutdown cannot lose it; shutdown never force-flushes (`stopMailboxDrainer()` just stops the loop).
2. **Gate before every write.** The render-gate (`render-gate.ts`) classifies the session's **persistent bounded headless-screen mirror** (`SessionScreen`, fed the session's output byte-for-byte from birth on the live path — its current viewport IS the live screen) and applies a per-app classifier profile (`gate-profiles.ts`: **claude** & **codex** use a dim-placeholder rule; **agy** uses a color-keyed `placeholderFg` rule — see below). For agy, "marker present" is more than a text match (#1474): `> ` also renders agy's slash-menu selection cursor, its dialog options and its per-turn transcript echo, so the profile additionally requires the marker row to hold the **cursor** and the marker glyph to render in one of the profile's measured colours — palette on agy 1.1.x, 24-bit and not bold on 1.5.x, #2015 (`markerRequiresCursorRow` / `markerFg`) — a row failing either is not a marker, so drift lands on `no-composer-marker` → HOLD. Clean (marker present AND a *positively-bounded* composer region — a rule/status line below the marker, never a scan to the screen bottom — with zero normal-intensity cells) → deliver; else → keep holding. One measured exemption (Spec 1313, 2026-08-06): claude paints a **suggested-command ghost** into an *idle* composer when its own last reply mentioned a runnable command, and the ghost's first char doubles as the software block cursor — SGR-7 **inverse at normal intensity** over a SGR-2-dim tail. The classifier exempts exactly that one cell (inverse + non-dim, at the headless cursor, with a **non-empty** dim tail as positive ghost evidence — `isGhostCursorCell`), so an idle ghost no longer classifies `busy` forever and strands messages to an unattended agent; it is deliberately not a blanket inverse skip (an inverse selection over a real draft keeps every other cell counted), and a real draft never trips it because claude never inverse-renders typed text (the block cursor rests on trailing whitespace) and a lone inverse cell with an empty tail — a 1-char draft with the cursor on its only char — stays `busy` (fail-toward-hold). codex renders its own ghost wholly dim, so the dim rule already covers it. **Why a persistent mirror, not a whole-ring re-render** (Spec 1313 round 2): the gate originally rebuilt the screen each check by replaying the whole output ring through a throwaway terminal. But #1205 caps the ring's newline-free `partial` at 2 MiB (`trimPartial` halves to ~1 MiB), and a claude/codex alt-screen frame is one giant partial — so once a busy long-lived agent's frame crossed the cap the ring handed the gate a **torn** front (dropped composer marker/rule → permanent `busy`), resurrecting the over-ceiling outage for exactly the busiest agents. A bounded terminal mirror needs only the live byte stream, so the cap is irrelevant, the live-ring tear is gone, each classify is O(viewport) not O(ring size), and the whole-render era's unbounded-`partial` OOM risk (#1047) is closed. The mirror is fed at `PtySession`'s single output chokepoint (`onPtyData` + the `attachShellper` replay seed), in lockstep with `RingBuffer.bytesWritten` — the **monotone** gate change-token (cumulative output bytes; the old `currentSeq:partialBytes` pair fell on a trim and could alias a stale verdict). The drainer still memoizes each verdict against the live session + that token so a static held screen skips re-classify; the cost-aware backstop backoff the whole-render era needed is retired (a viewport classify is cheap regardless of history). The throwaway-terminal `classifyScreen(snapshot)` path survives only for the fixture suite. (Caveat: on adopt/reconnect after a Tower restart the mirror is seeded from the FULL shellper replay — ≤8 MB wire cap; only the *ring* seed is `capRingSeed`-trimmed to 1 MiB (PIR #1354) — so a long-lived alt-screen frame is born torn only when its coherent start predates the shellper's whole retention; that residual case classifies not-clean → the gate HOLDS, fail-safe, and self-heals on the next repaint. Startup cost is bounded by draining each >1 MiB seed's parse before adopting the next session, measured ~58 ms/session at 8 MB. Residual tracked as #1361.)
2b. **The gate's INPUT half (Issue #1473).** Until #1473 the gate proved emptiness from **output** alone — `RingBuffer.bytesWritten` (the monotone change token) and `lastDataAt` (the output settle) — so it saw the app repaint but was blind to the human. Two races survived: a keystroke landing *after* the token sample (the token counted output, which a keystroke does not move, so both samples agreed and the write went onto a line someone had started typing on), and a keystroke landing *just before* the sample and not yet echoed (both samples agree **correctly**; no counter can catch it, only a clock). `PtySession.write()` — the single funnel every writer that reaches the PTY *through Tower* passes through; `afx attach` writes the shellper socket directly and is the one exception (see 5) — therefore carries a monotone **`inputSeq`** counter and a **`lastInputAt`** timestamp. `inputSeq` is folded into the change token (closing the first race), and `INPUT_SETTLE_BEFORE_WRITE_MS = 300` sits beside the 250 ms output settle (bounding the second). A write either input guard stops is held as `busy:recent-input`. **Issue #1664 retired the OUTPUT half of both guards, for apps measured to tolerate it; the input half above is untouched.** `bytesWritten` and `lastDataAt` describe the WHOLE SCREEN, and a working agent repaints its spinner and streaming transcript a **median of 8 times a second** — mean interval 122 ms, and only 3 of 728 observed seconds offered a 250 ms gap — while its composer region stays byte-identical for runs of **107 s, 60 s, 304 s, 81 s and 149 s** (1242 whole-screen changes against 4 region changes over the same 1500 real repaint frames). So the 250 ms whole-screen quiet was unobtainable for the length of a turn: 227 deliveries in 24 h waited past 2 s, mean 54 s, max 561 s — every one of them onto a composer that was empty and safe, since claude/codex queue input received mid-turn. The output question is now asked of the composer alone: `composerRegionFingerprint` (render-gate) hashes the classified region's text, row span, cursor and geometry, and a write requires that fingerprint unchanged across two samples ≥ `SETTLE_BEFORE_WRITE_MS` apart (`noteComposer`, a per-session `WeakMap`; `MAX_COMPOSER_SAMPLE_GAP_MS` = 2 s bounds how long an observation may go unrefreshed before the clock restarts, so a stale sample cannot authorise a write onto a just-repainted composer). The whole-screen settle is KEPT as an alternative proof — no output at all is strictly stronger, and it lets an idle recipient deliver on its first pass. The residual hold is named `busy:composer-redraw`, self-clearing, with a `retryAfterMs` that shares #1473's one-shot re-drain timer. **The licence is per-app**: `GateProfile.queuesInputMidTurn` gates it, and an app without it keeps the #1573 whole-screen settle end to end (pre-lock and in-lock alike), so a newly added profile is conservative until granted. All three shipped profiles carry it, from two different kinds of authority, and the difference is worth keeping straight. **claude 2.1.266 and codex 0.153.4 are MEASURED** true by the acceptance harness (`scripts/bugfix-1664-streaming-delivery-harness.mts`, evidence in `codev/evidence/1664-streaming-delivery/`): 100 and 20 delivering trials respectively, 0 head-loss, every message submitted. **agy is set by OWNER RULING (2026-09-09) and is UNMEASURED** — the owner's call is that mid-turn delivery is universal and only human input holds messages. The failure mode that ruling accepts: if agy drops or mishandles input arriving mid-turn, the body strands in its composer unsent, the classifier then reads it as `user-text`, and every later message to that agent queues behind it until a human clears the line — a stuck agent with a visible cause rather than silent loss, but not ruled out by anything here. Settling it is a harness run (`--harness agy --scenario streaming --assume-queues-input`), not an argument. The fingerprint covers the region's text, row span, cursor, geometry AND its per-cell SGR attributes — the last because the synchronous in-lock precheck compares fingerprints without re-classifying, so a dim placeholder becoming normal-intensity typed text of the same string would otherwise compare equal. **The order in `mailbox-delivery.ts` is load-bearing**: classify → composer stability → **input re-check** → **input settle**. A `!verdict.clean` return precedes the input settle, so a *non-empty* composer can only ever produce `busy:user-text`, never `busy:recent-input` — the two verdicts describe different guards and are not interchangeable. A race detected *during* the paced write is **reported** (`racedByInput` → `unverifiedCause`) and never retried; re-writing a message that already landed is the #1584 re-injection failure. `MailboxDrainer.noteOutcome()` exists because `tower-routes.ts` calls `deliverAgentMailSerialized` directly on the `afx send` request path, outside the drainer, so the re-drain must be armed from there too.

2c. **Terminal replies are stripped from the input SIGNAL, never from the PTY (`terminal-replies.ts`).** xterm forwards DA/DSR/CPR/XTWINOPS/DECRPM/DECRQSS/OSC-colour/focus **replies** upstream through the same path as keystrokes. Counting them as input would hold messages with nobody at the keyboard, and would **self-trip**: delivery repaints the TUI → the TUI queries the client → the client answers → the answer reads as typing. The filter is server-side so it covers every client, not one cooperative one (`apps/web`'s own stripping is partial and only during `rc.initialPhase`). It is **signal-only** — the PTY still receives every byte verbatim, because applications block waiting on their own DA/DSR answers. Both failure directions are silent: an under-strip holds messages with nobody present; an over-strip stops counting a real keystroke and silently re-opens the race while every gate test still passes. The reply table is therefore **pinned to the installed `@xterm/xterm` version by a test** — a bump that adds a newly-answered query (kitty keyboard, XTVERSION) turns into an uncounted-reply hold and must not pass silently. `AF_LOG_INPUT_SIGNAL=1` prints, per external write, the raw chunk, what was stripped, and what survived; `survived=<NOTHING>` is the hands-off marker.

3. **Honest response vocabulary.** `delivered` (gate passed, write completed) or `held` + row id + **why-held reason** ∈ {`busy` (draft/menu/mode), `no-profile` (unknown app), `no-live-pty` (no live terminal)}. Additive over the old shape (`ok`/`terminalId`/`deferred` retained for old binaries; a `held` outcome is still `ok:true`). Surfaced to senders through `packages/core/src/tower-client.ts` and `commands/send.ts` (both single-send and `--all` aggregation). **The reason alone is not a diagnosis (#1482).** `busy` conflates two opposite situations: a human at the line (`user-text`, `recent-input`, and — since #1664 — `composer-redraw` for a composer still being painted; all self-clearing) and a classifier that could not verify anything (`no-region-end` / `no-composer-marker` / `no-profile` — the hold never clears without intervention). `GateVerdict.detail` used to die inside `DeliveryOutcome`, so every operator surface showed a bare `busy` for both and offered the same remedy. Migration **v18** adds a nullable `mailbox.detail` column (PRAGMA-gated, deliberately with no CHECK constraint — SQLite cannot `ALTER` one in, and declaring it only in `GLOBAL_SCHEMA` would make a fresh install structurally differ from an upgraded one, which the convergence test forbids; the `MailboxGateDetail` type is the enforcement). `setHeldVerdict` writes reason+detail in one statement, and its own SQL carries the changed-only predicate (`AND (reason IS NOT ? OR detail IS NOT ?)` — `IS NOT`, not `<>`, because both columns are nullable and `NULL <> NULL` is NULL rather than false), so `updated_at` keeps meaning "when the verdict last moved" for every caller, not only the delivery pass that also guards at its two call sites; non-gate holds write `detail: null` so a stale detail cannot outlive its verdict. **Text in the box is not always typed there (#2290, #2310).** Claude Code echoes a command above the panel it opens (`❯ /config`), and a permission prompt stands under the echo of its turn; the panel's top rule under that echo is drawn like a box's, so the locator finds a box holding it. `classifyBuffer` therefore calls text `user-text` only where `isTypedText` says it was typed: the screen does not end in a panel's footer ("esc to close", "esc to cancel", …; `panelOn`, which allows for the line Claude Code may draw under an open panel), and the cursor, while it is shown, is in the box (a half-drawn frame over a real draft has it hidden and elsewhere). Otherwise the screen has no input box, `no-composer-marker`, as a panel with no echo always read. It is asked only of a screen that is already not clean, so it names a hold and never changes whether a message is delivered; an empty box is never asked where its cursor is (two recorded Windows screens that rightly deliver have it outside). Per app (`GateProfile.echoesAbovePanels`): measured on Claude Code only. The conversation view, the owner notice and the served state all go by this one verdict. It surfaces as a `reason:detail` sub-code on `afx inbox`, `afx inbox show`, the send response, the cron held log, the escalation log and its SSE payload. **No input box found (#2214)**: after the liveness threshold of consecutive passes held `no-composer-marker` or `no-region-end` (a `no-profile` pass ends the run, though the liveness alarm counts it), and that run has lasted `LIVENESS_MIN_MS` on the clock (#2505: a count alone was ~14 s, since fast retries feed it; a session Tower adopted after a restart is not counted until it draws again or `REATTACH_GRACE_MS` passes, its copy being a cut of the replay), `noInputBoxFor` (`mailbox-wiring.ts`) re-reads the live screen, and while it still reads so every surface carries `NO_INPUT_BOX_WORDS` (sdk). An open panel, a picker, an app whose look has changed and one that exited to a shell all read alike, so the words claim only what is true of all of them; Tower recognises no panel and sends no key. The served state is a `needs-input` of kind `dialog` with the screen id `no-input-box` and a one-line summary: not a new kind, which an older Tower would refuse a whole read for. An agent that reported what it asks (a detail of any kind but `other`) is served that ask instead: a prompt is what hides the box (#2310). So a reader that names the wait asks `foundNoInputBox` (sdk) first. The fact is never stored and the reason is unchanged. `isUnverifiableVerdict` (`utils/hold-verdict.ts`) is the single predicate splitting the two classes — the owner starvation notice branches on it to avoid suggesting `afx interrupt` against a human mid-draft. A `no-live-pty` hold is branched on first (#2182): no terminal listed for the builder means it was stopped, told as "held until it is resumed" with `afx spawn <issue|id> --resume`; a listed terminal with no live session is still STUCK, with the same remedy, never `afx interrupt`. The notice is once per episode across Tower restarts: `noticedThisEpisode` (`db/mailbox.ts`) treats the newest notice as current while the agent's eligible held mail has covered every moment since it, so the in-memory guard's reset at boot no longer re-tells an old hold. An architect's held mail is noticed only for a screen the gate could not verify (`no-composer-marker`, `no-region-end`) or a dialog a person must answer (`dialog:account`, `dialog`; #2286), never for a person typing or a hold that clears by itself, and to the workspace's front door (`main`, else the first registered), never to the stuck architect itself; when the stuck one is the front door there is no notice (#1897). Its remedy never names `afx interrupt`, which would end the architect's turn.
4. **Delivery moments** (each runs the gate; the gate decides): enqueue-time, **user-submit** trigger, **output-quiescence** trigger (Spec 467 `lastDataAt`), and a **poll backstop** (`DEFAULT_BACKSTOP_INTERVAL_MS = 1500`). Submit/quiescence come from `PtySession`'s single `handleUserInput` chokepoint. A missed trigger only delays to the next backstop — it can't corrupt anything (triggers *schedule*; they never authorize).
5. **Write serialization — two locks, one order (Issue #1365).** `write-queue.ts` chains writes for one *agent* on completion (keyed by `agentKey` — per-agent, not per-PTY; a message's text and its Enter are one unit), so concurrent gated deliveries to one agent can't interleave/blob. The delivery's write edge then takes the per-*terminal* submission lock (`session-submit.ts`) as a **leaf** inside that per-agent serializer, via `submitMessagePaced` — the same lock `escape`/`interrupt`/the delayed `^C` take. **Lock order is always per-agent → per-terminal, never the reverse**, so there is no cycle; re-entrancy is impossible too, since `PtySession.write()` emits no `'submit'` signal (only `handleUserInput` does). The lock wraps the *write* only, never the gate classify — `--interrupt` is the human's escape hatch and must not queue behind a screen classification; its own looks (#2300) and the conversation view's line are the bounded exceptions. Held rows drain **oldest-eligible-first**: a row is eligible when `not_before IS NULL OR not_before <= now`, so a pre-due delayed row (Spec 1313 round 3) is excluded from the scan and never blocks a later row that is already due.

   *Why converged.* Until #1365 the two locks were **disjoint** and the resulting cross-path race was an accepted boundary ("a gated delivery only ever writes onto a render-verified empty prompt; `interrupt` is an explicit human action"). That reasoning covered one ordering and missed two: a `^C` landing inside the *delivery's own* text→Enter window (50–130 ms+) cleared the composer, so the delivery's Enter submitted nothing — yet every byte reached the PTY, the write reported success, and the row was marked **`delivered` for a message the agent never saw**; `--escape` produced the truncated variant, and is the *more* likely trigger for a long body, whose exposed window is longest. The "a human is at this terminal" premise also fails for the **delayed** `^C`, which fires unattended.

   *Asymmetric acquisition.* A delivery **declines** a contended terminal (`trySubmitToSession` → hold `busy`, retry next pass) rather than queueing, because `MailboxDrainer.tick` walks agents sequentially and one blocked delivery would stall every other agent's messages plus that tick's escalation/prune. It costs nothing: a contended terminal means the in-lock precheck would have aborted anyway. Operators **block**, bounded by `OPERATOR_SUBMIT_WAIT_CEILING_MS` (2 s) — a paced write is planned at `(pieces−1)×5+80` ms (about 0.6 s for a 48 KiB body) and holds the lock until its last write has really been made, later on a held-up event loop (Issue #2424: its writes are one chain, each step scheduled by the one before, so a late loop delays a long message but cannot reorder its pieces), so an unbounded wait could stall `afx interrupt` behind it. **The ceiling may only bypass a DELIVERY write, never another operator** (`SubmissionKind` + a pending-operator count): operator-vs-operator was always fully serialized before #1365, so a ceiling that could skip a queued or in-flight operator would make that pair strictly *worse* than the old behaviour. With that restriction the "never worse than the old status quo" guarantee is true per pair — op↔op unchanged and unbounded; op↔delivery serialized under the ceiling and degraded to the old disjoint-lock behaviour above it; delivery↔delivery unchanged. Past the ceiling the operator write proceeds **unserialized** with a loud WARN **and** an explicit `degraded: true` in the `/api/send` response (surfaced by `afx send`), because the interrupt path must not report an unqualified success for a body that may have interleaved. Degraded writes are counted per session, and a delivery that was raced reports `preempted` → **holds its row for redelivery** rather than reporting a delivery that may have been clobbered (trading a possible duplicate for never falsely reporting delivery, the same call the dropped-write branch already makes).

   *What is and isn't guaranteed.* **Serialization is the structural guarantee**: no lock-taking writer can put bytes on a terminal while another's submission is in flight. The delivery additionally re-validates `writable`, the gate's change token, and the row's own status **inside** the lock. Before #1473 that narrowed a window without closing one, because the token counted *output* only, so un-echoed input from a writer the gate did not observe (the raw `/api/terminals/:id/write` passthrough, or a human's keystrokes) could still read as unchanged. **#1473 closed that** (see 2b): `inputSeq` is folded into the token, so every writer that reaches the PTY through `PtySession.write()` is observed — keystrokes and the `/write` passthrough included — and the 300 ms input settle bounds the echo lag on top. **One writer remains uncovered: `afx attach`**, which pipes stdin straight to the shellper socket and never passes through Tower's `PtySession` at all, so its keystrokes move no counter; a draft typed there is caught only once the app has echoed it and the classifier can read it off the screen. The in-lock precheck's structural value is that it keeps the acquisition policy a free choice: switching the delivery from declining to waiting (e.g. #1481 ordering an interrupt ahead of its body) stays safe.

   *Delayed `--interrupt` sequencing.* The timer fires **only** the `^C` (at a reported ask, Esc: see 7; inside the lock, re-checking liveness there); the body is an ordinary `not_before` row that delivers through the gate afterwards. It is left out where the body could not follow or Tower cannot tell: an app with no profile, a screen with no input box, or one it could not read for a second (#2300). So the body can never land mid-turn — but `^C`→body is **not atomic** by design: the gate re-decides, which means the delayed interrupt guarantees "the turn was ended", never "this body is next".
6. **Rows address agents, not PTYs.** A respawned terminal for the same agent drains its predecessor's held messages on the first clean gate pass. Dead-session sends persist as `no-live-pty` and deliver on respawn (no drop-with-WARN).
7. **`--interrupt`** is the sole bypass — an explicit, deliberate sender action (interrupts the agent, writes without waiting for an empty prompt). It still looks where it writes (#2300, `servers/interrupt-enter.ts` `writeInterrupt`), in one hold of the terminal's lock: first, which chooses the key: `^C` on an input box; Esc on an ask's dialog (one `^C` leaves it up: recorded on 2.1.347, the `permission-ctrl-c` capture); else nothing is sent (409 `NO_INPUT_BOX`, or `DIALOG_SHOWING` for a screen only a person answers). A panel that ends in a question's very footer reads as an ask too, so the Esc also needs the agent's own `needs-input` report (`askReported`); without it the screen counts as a panel. After the key it looks for an input box, an empty one after an Esc (which, unlike `^C`, leaves a draft), else the message goes on as an ordinary held row and the answer's `interruptNote` says why. "Input box" is `afx interrupt`'s reading (#2290). The row is `held` from that key and `delivered` only once written whole. `force` overrides none of this for an app with a profile; for one without, where no look is possible, it is the sender's choice to write without looking, and without it nothing is sent. One hold, because a second interrupt's `^C` straight after the first makes an idle Claude Code exit. It is a per-message command, not a timeout/valve, so it does not weaken the no-force-path invariant. `noEnter` sends are gate-checked staging (write text, no Enter) → report `delivered`.

#### Escalation & visibility (never delivery)

A held row past the escalation age (`DEFAULT_ESCALATION_MS`, default 60s; `~/.codev/config.json` `mailbox.escalationSeconds`) is flagged `escalated` and emits the `mailbox-escalation` SSE event — **visibility only, never a delivery trigger**. Every held-state change (hold/deliver/supersede/dismiss) fires `overview-changed` so the dashboard/VSCode held-count indicators stay live (`setMailboxBroadcaster(broadcastNotification)` wires the boot-time drainer, which has no `RouteContext`, into the SSE fan-out). `afx inbox` lists held rows (workspace-scoped; metadata only, never bodies), `afx inbox show <id>` displays a single row including its body (the one body-surfacing CLI view; works on a row of any status), and `afx inbox dismiss <id>` soft-marks a row dismissed (any workspace operator; CLI-only).

**The held COUNT and the held LIST disagree by design — do not "fix" it (Issue 1450).** The
count (`heldSummaryForWorkspace`, behind `OverviewData.heldCount` and every badge/alarm surface)
filters `not_before IS NULL OR not_before <= now`; the list (`listHeld`, behind `GET /api/inbox`)
has **no** `not_before` filter. So a pre-due `--delay` send is listed but not counted, and
`heldCount <= inbox.length` always. This is deliberate: a scheduled send is "scheduled, not
stuck" and must not raise an attention indicator. Any surface rendering both must show the split
rather than reconcile it — `afx inbox` labels pre-due rows `scheduled`, and the dashboard popover
groups `Held (N)` (N === the badge count) above a separate `Scheduled (M)`. The corollary is that
with 0 due and 1 scheduled row the badge does not render at all, so a scheduled-only state is
visible **only** in `afx inbox`; changing that means changing what the badge counts, not how the
list is filtered.

Terminal rows (delivered/superseded/dismissed) are pruned after `mailbox.retentionDays` (default 30) by the drainer; **held rows are never pruned**. Cron delivers through the same gate via `deliverCronMessage` (`cron-delivery.ts`) with a per-task supersede key (a newer run replaces the older *held* row) and logs the real outcome.

#### Address Resolution

`afx send` resolves addresses via Tower API with tail-matching: `"0109"` matches `"builder-spir-0109"`. Supports `--all` for broadcast, `--file` for file attachments (48KB max), and `--raw` to skip structured formatting. With no live PTY, resolution falls back to the global.db agent registry so the message holds (`no-live-pty`) instead of 404ing.

**One structured address, one parser (Spec 1940, stage 1).** An address is text only at the edges. `parseAddress` in `packages/sdk/src/address.ts` (exported as `@cluesmith/codev-sdk/address`) is the only parser: the CLI, Tower and the VS Code extension all call it, and a shared table of addresses (`address-conformance.test.ts` in `packages/codev` and in `apps/vscode`, beside the SDK's own tests) holds them to one result. It returns an `AgentAddress` (`codev-types`, `messaging.ts`): where the agent is (`owner?`, `tower?`, `workspace?`) and which agent (`{ kind: 'architect', name? }` or `{ kind: 'id', name }`). `formatAddress` is its inverse. The local forms are:

| Text | Meaning |
|---|---|
| `architect` | From a builder in its own workspace: its spawning architect. Otherwise the front door: `main`, else the first registered |
| `architect:<name>` | A named architect in the sender's workspace |
| `<id>` | A builder (exact id, then a unique tail) or a shell, in the sender's workspace |
| `<workspace>:architect` | The front door of another workspace, whoever sends |
| `<workspace>:architect:<name>` | A named architect in another workspace |
| `<workspace>:<id>` | A builder or shell in another workspace |

The grammar already has room for a Tower (`afx://<tower>/…`, `afx://<owner>@<tower>/…`), and the type carries `tower` and `owner`, so stages 2 and 3 need no second migration. Stage 2 (Spec 1967, section 10 below) hands an address naming another of the owner's Towers to the sending Tower's peer machinery; one naming this Tower's own name resolves locally, and one naming an owner (stage 3) is refused. What reaches only this Tower's agents (`afx interrupt`, `afx refresh`, a cron task's target) still refuses any `afx://` address (`localAddressOnlyMessage`, `utils/agent-names.ts`). `architect`, `arch` and `builder` are reserved and cannot be a workspace's explicit name; a directory called `arch` or `builder` keeps resolving by its two-part local forms as before.

**The builder rule.** Permission and affinity are separate questions. *Permission* (is the sender a builder, and which architect may it name) is asked of the sender's own workspace for every target: a builder may name only its spawning architect, with or without its workspace written in front, and reaches any other workspace through that workspace's front door. *Affinity* (bare `architect` goes to the architect that spawned the sender) applies only inside the sender's workspace. Architects and humans may name any architect on the Tower. `refusalToAddress` exposes the permission half alone, and the reply footer and the address book both ask it, so neither can print an address the resolver would refuse.

**Workspace address names** (`utils/workspace-address.ts`, the only place the rules live). The name an address uses for a workspace is its explicit name (`known_workspaces.address_name`, migration v20, set with `afx workspace name`) or else its directory basename, compared lower-cased. Two running workspaces that share a basename have no address name until one is given an explicit one: an address using it fails `AMBIGUOUS`, listing both. The table is read only when an address names a workspace, so a same-workspace send costs no query. `printableAddressName` decides what may ever be PRINTED as an address (a frame, the listing, `afx whoami`): a name outside the component rule (`[a-z0-9][a-z0-9._-]*`) still resolves as before but is never printed.

**Cross-workspace frames.** When the sender is an agent in another workspace, `formatCrossWorkspaceMessage` (`utils/message-format.ts`) names it by full address and puts the reply on the footer line, keeping the frame at three lines:

```
### [ARCHITECT codev:architect:review MESSAGE → tunnel | <time>] ###
hello
###############################  (reply: afx send codev:architect:review "…")
```

`crossWorkspaceOrigin` (`tower-messages.ts`) chooses the reply: the sender's own address when the recipient may use it; for a builder written to by a named architect, that workspace's front door, and only when the front door resolves to that architect now; otherwise `reply through your architect`; and `no reply address` when the sender's workspace has no printable name. The frame is composed when the message is stored, so a held message carries the sender's name as it was then. A same-workspace send never enters this code: its frame is byte-identical to before (snapshot-tested).

**The address book.** `GET /api/address-book?workspace=<path>&from=<id>` (`servers/tower-address-book.ts`) lists every registered workspace and, for the running ones, their agents as addresses, for the caller. `sendable` is not a second copy of the rules: each address is written as text, parsed, and resolved as the caller through the real resolvers, and is true only when that reaches the agent on that line. That costs about one small query per listed agent, and is the price of the listing never disagreeing with a send; do not make it faster by copying the permission rules into the listing. `afx workspace list` prints it. `afx whoami` derives the caller's own address from the same naming module on its read-only global.db handle, counting a workspace as running when it has a `terminal_sessions` row (a stale row after a crash therefore counts a stopped workspace as running).

**A CLI newer than the running Tower.** Right after an upgrade the Tower already running is the old one. Its catch-all 404 is plain text with no error code, which is how the SDK tells "this Tower has no such route" (`unknownRoute`) from a route's own 404; `afx workspace list` and `afx workspace name` then say the Tower is older and how to restart it. `afx whoami` checks for the `address_name` column and says the database has not been migrated by a Tower of this version. An older Tower answers a send too, but with its own parser: it reads `<workspace>:architect:<name>` as a builder called `architect:<name>` and says it was not found. So when a send of that form comes back `NOT_FOUND`, and only then, `afx send` asks the liveness route, `GET /health/live`, through the SDK's `getLiveness()` (`explainNotFound`, `commands/send.ts`; #1977). The route costs Tower nothing and shipped in the same release as the address form. A Tower that reports its version there knows the form, and its not-found stands. One that has no such route is the older one: `unknownRoute`, from the catch-all 404, or from a keyless 401 when that Tower's public `/health` answers. A route that gives no answer at all is reported as a busy Tower, not as an older one.

#### Sender attribution (message headers)

`formatMessageForTarget` (`tower-routes.ts`, via `utils/message-format.ts`) is the single funnel: it wraps a delivered body in a header keyed by target + `from`. There are three classes. A message **to a builder** renders as `[ARCHITECT INSTRUCTION]`, or `[ARCHITECT:<name> INSTRUCTION]` when `from` is an `architect:<name>` identity (#1478). A message **to an architect with a `from`** takes its label from the sender's SHAPE, not from a hardcoded role — `[BUILDER <id> MESSAGE]` for a builder, `[ARCHITECT:<name> MESSAGE]` for architect → architect. And (#1494) a message **to an architect with `from === VSCODE_USER_SENDER`** (the `'vscode-user'` wire constant in `@cluesmith/codev-types`) renders as `[USER via VS Code]`. That third class exists so a human's VS Code action relayed to the architect is distinguishable from a peer-architect instruction. The VS Code Approve-gate button sends its relay with that `from`; the extension itself never runs `porch approve`. Under the builder-runs-it convention the architect passes the relay to the builder, which runs the command in its own worktree.

**Naming the architect is what makes the header answer its question (#1478).** `afx send` carries the specific architect as `architect:<name>` (`architectSenderId()`, shared verbatim by `afx interrupt` and `afx refresh`) instead of collapsing every architect to the generic string `architect`; the `mailbox` row's `from_agent` is the carrier, so `afx inbox` and the dashboard inherit the same identity from the shared store. Two rules keep the label honest, both enforced in `message-format.ts` rather than at call sites. First, **role follows the sender's prefix, not the validity of its name**: an architect-shaped sender whose name does not validate (`architect:Main`, the empty `architect:`, the default auto-numbered `architect-3`) degrades to the bare `ARCHITECT`, never to `BUILDER architect-3` — a wrong role on a real identity is the defect the label exists to prevent, and the prefix test mirrors `looksLikeBuilderId`, which excludes `architect*` for the same reason. Second, **nothing reaches the framing unvalidated**: the architect branch validates the name against `ARCHITECT_NAME_PATTERN`, the builder branch against `SAFE_SENDER_ID`, so an id that merely looks architect-shaped cannot forge a `### [...] ###` block; an unshowable one degrades to `BUILDER <unknown>`. `POST /api/send` refuses a `from` failing that same predicate (`isSafeSenderId`, `MAX_SENDER_ID_LENGTH` = 128) before the row is persisted — the sender is otherwise the one unbounded field on a public local route, and `afx inbox` sizes its `FROM → TO` column to the widest stored value, so an unbounded identity would be a rendering cost paid by every row.

**Every wrapper is self-attesting (#1574).** The header also names the RECIPIENT — `[BUILDER <sender> MESSAGE → <to_agent> | <ts>]`, and likewise for the other two variants — where `to_agent` is the canonical identity the `mailbox` row is keyed on. Without it no pane-reader could verify a frame on its screen was addressed to it: a genuine misdelivery was invisible to its victim (the one party positioned to detect it), and a false claim of one could not be refuted from the screen. `toAgent` is a required formatter argument, so the recipient is threaded from resolution rather than defaulted. Builder-bound frames additionally carry `(reply: afx send architect "…")` **on the closing delimiter line** (`formatArchitectToBuilderMessage`) — the reply channel stated at the point of need, because a builder that types a reply as assistant text in its own terminal reaches nobody and gets no feedback (the real defect behind #1530). The same line, not a fourth one, is deliberate: `message-write.ts` sends frames of `BRACKET_MIN_LINES` (4) lines or more — or over `BRACKET_MIN_BYTES` — as a bracketed, chunked paste (#1567), so a trailing line would move every short architect→builder message off the single-write path as a side effect of a formatter change. `--raw` sends are unwrapped and gain neither.

**A builder's estimate rides in its header (Spec 2458).** A builder → architect frame within one workspace carries the builder's own figure after `MESSAGE` when it has said one: `### [BUILDER builder-aspir-2458 MESSAGE · 40% → architect | <ts>] ###`. Tower reads it as it frames the message (`builderEstimateFor` in `overview.ts`), from the sender's worktree through the same resolution the pages use (the registered worktree, the stored identity, `projectIdForWorktree`, `findProjectFolder`, `readEstimate`), so the header and the page never disagree, and a builder on an older CLI still sends it. Only `readEstimate`'s validated integer reaches the frame, formatted by `formatBuilderMessage` (` · <n>%`), never copied from the file, so a hand-written file cannot forge framing; anything else gives today's header byte for byte. Raw sends, architect and non-agent senders, a sender of unknown workspace, the Machine Manager and cross-workspace frames carry none. The frame stays three lines (the bracketed-paste threshold above is untouched), and the delivery check needs no change: `echoNeedle` and `framesLeftOnLine` read only the first line's letters and digits, still unique by the timestamp, against the head that was stored. The one parser of the header's fields, the web conversation view (`apps/web/src/conversation/model/messages.ts`), names the sender the same with or without the figure.

**The limit (do not build on this header as proof):** `from` is caller-controlled, so within Tower's keyed boundary (post-#1421 every route accepting this message requires the shared local key) the header **differentiates** senders for triage, it does **not** prove provenance. This applies to **both** attributed classes, for the same reason: a `[USER via VS Code]` header does not prove a human click, and an `[ARCHITECT:<name>]` header does not prove that architect sent it — the name is validated for *shape*, which bounds what can be rendered, not for *authenticity*. Naming the sender is the #1094 header-laundering concern in miniature: a recipient must not treat a header as authorization for what the body asks. A gate-spending or bypass-spending decision still requires the standing provenance bars (the human's word in the executing channel, or evidence independent of the requesting chain), never a header alone.

### 8. Identity Resolution (`afx whoami`) (Spec 1134)

**Location**: `commands/whoami.ts` (composes `detectCurrentBuilderId`/`detectWorkspaceRoot` from `commands/send.ts` and `lookupBuilderSpawningArchitect` from `state.ts`)

`afx whoami` reports the current terminal's agent identity (workspace, type, name) from Tower/global.db's perspective. Identity precedence is fixed: **builder-worktree cwd match** (canonical id verified against global.db — same resolution `afx send` uses, including the #1094 rule that an unverifiable worktree identity throws rather than falling through) → **`CODEV_ARCHITECT_NAME`** (the Tower-injected architect env var, read directly — NOT via `currentArchitectName()`, whose `main` default is deliberately not used here) → **unknown** (exit 1, no implicit `main`). Strictly read-only against global.db: `lookupBuilderSpawningArchitect(builderId, workspacePath?, db?)` accepts an optional connection so whoami passes its own readonly handle instead of the read-write `getDb()` singleton. Workspace display name comes from `known_workspaces` with directory-basename fallback (informational field only — fail-loud applies to type/name). `--json` emits `{workspace, type, name, architect?}`; failures emit `{"error": ...}` on stdout plus a human explanation on stderr. Works without Tower running. The shipped `/arch-init` skill builds on whoami for architect identity adoption + state recovery from `codev/state/<name>.md`; it is maintained in both Claude and Codex provider skill trees. Architect state files are per-person (every team member has their own `main`, so a committed one collides across the team) and gitignored via `codev/state/*.md`; builder thread files (`codev/state/<id>_thread.md`) have the opposite lifecycle and are versioned via a `!codev/state/*_thread.md` negation, since they ship with each builder's PR (Issue #1192). `codev init`/`adopt`/`update` all source this rule pair from the single `CODEV_GITIGNORE_ENTRIES` constant (`packages/codev/src/lib/gitignore.ts`); `codev doctor` audits the split via `auditStateFileIgnore()`.

### 9. Read-only Checks (`codev check`) (Spec 1951)

**Location**: `packages/codev/src/commands/check/` (`pr.ts`, `deploy.ts`, `worktree.ts`; shared `runner.ts`, `allow-list.ts`, `git-facts.ts`, `porch-only.ts`, `settings.ts`, `render.ts`, `report.ts`)

`codev check pr <N>`, `codev check deploy <N>…` and `codev check worktree <id|path>` collect what an architect reads before recommending a merge, after merges, and before `afx cleanup`. They are read-only by construction, not by convention:

- **One runner, closed allow-list.** Every subprocess goes through `runner.ts`, which receives an argv (never a shell string) and checks every token against `allow-list.ts` before spawning; an unknown subcommand or flag is refused (exit 2), never passed through. Diff-family commands must carry `--no-ext-diff --no-textconv`; `status` only with `--no-optional-locks`; `merge-tree` only with `--write-tree`; `fetch` only in the ref-neutral form (`-c gc.auto=0 -c maintenance.auto=false fetch --no-write-fetch-head --refmap= origin <sha>…`). The only writes are object-store additions (fetched packs, the trial merge's unreachable trees). Live tips come from `ls-remote`; the local `origin/<branch>` is never trusted.
- **Audited imports.** `__tests__/imports.test.ts` allows each source file in the directory only listed imports: only `runner.ts` may import `child_process` or the forge dispatcher, only `index.ts` imports commander, and each module imported from outside (`agent-farm/lib/keep-list.ts`, `agent-farm/lib/builder-scaffold.ts`, `worktree-write-guard.ts`) is held to its own import list and to read-only `node:fs` names. The auditor is regex-based: a comment containing `from "x"` reads as an import. Stub-`PATH` tests record every `git`/`gh` argv at run time and fail on anything off the list.
- **Forge concepts.** Only `pr-view` (with optional fields `headRefOid`, `isDraft`, `mergeable`, `mergeStateStatus`, `mergeCommit`, `mergedAt`, `reviewDecision`), `pr-search`, and the two read concepts added for it, `commit-checks` and `workflow-runs`. A preset that cannot supply one makes the dependent check `not run` naming the concept; gitlab and gitea disable the two new ones explicitly so they never fall through to `gh`. A project's own concept override and a user-configured merge driver are trusted, as everywhere in Codev.
- **One scaffold rule with cleanup.** `agent-farm/lib/builder-scaffold.ts` (`isBuilderScaffold`, `isSpawnMade`) defines what spawn put in a worktree — `.builder-*`, the write guard, `opencode.json`, and each entry spawn linked in from the main checkout (symlink, hard link, or unchanged copy of the same path). `codev check worktree` and `afx cleanup`'s verdict both import it; `keep-list.ts` likewise gives both `cleanup.keepIgnored`. Path comparisons go through real paths (`realPath`/`comparablePath`), so a directory spelled differently from git's (symlinked parent, macOS `/var`, Windows 8.3 names) gives the same verdicts.
- **Output contract.** Verdict first; statuses `ok`/`attention`/`info`/`not-run`/`off`/`skip`, where `not-run` always counts as attention; exit 0 clear, 1 attention, 2 the command failed. `--json` is schema 1 (`report.ts`).

### 10. Cross-Tower Messaging Through Codev Cloud (Spec 1967)

**Location**: `agent-farm/peer/` (`contract.ts`, `sender.ts`, `outbox.ts`, `cloud-client.ts`, `peer-list.ts`, `cloud-wiring.ts`, `receiver.ts`, `discovery.ts`, `grants.ts`, `switch.ts`, `records.ts`, `surfaces.ts`, `store.ts`), `lib/tunnel-client.ts` (the verified entry point), `servers/peer-routes.ts`, `commands/peer.ts`, `commands/peer-status.ts`; shapes and constants in `@cluesmith/codev-types` (`peer-wire.ts`). The design is spec 1940 (Decisions 2 and 4 to 9); the Tower half and the wire contract are spec 1967; the cloud half is codev-cloud #22.

An agent on one of the owner's Towers sends to an agent on another, both behind NAT: `afx send afx://devvm/codev:architect:local "…"`. The sending Tower (S) calls Codev Cloud (C) over HTTPS; C attests who S is and forwards the request down the receiving Tower's (R) existing tunnel. No new port listens anywhere.

- **One module speaks the wire.** `peer/contract.ts` is the only production file that builds a contract header, parses a statement, computes a MAC or maps an HTTP status to an outcome; a structural test (`peer-contract.test.ts`) enforces it. A correction from the cloud is a change to that file, its tests and the shared vectors. The stand-in relay every two-Tower test runs on (`__tests__/helpers/stand-in-relay.ts`) never imports it, so the two cannot share a misreading.
- **One implementation of the `/__tower/` path rules.** `packages/types/src/peer-path.ts` (exported from `@cluesmith/codev-types`) holds both readings of a request path: `judgeTowerPath`, the `/t/` proxy barrier Codev Cloud applies to the string it is about to send, and `isUnderPeerEntryPath`, which the Tower's tunnel client calls at its peer entry point. `packages/types/fixtures/peer-path-cases.json` is the test table for both, run from `packages/codev`. Codev Cloud is to call `judgeTowerPath` from the published package and keep no copy, once a release publishes it (codev-cloud issue 34); until then the cloud runs the identical function from its own module. A change to either reading is made here and reaches the cloud through a release and a moved pin.
- **Provenance.** C forwards each request with a statement (the sending and receiving Tower ids, the sender's slug and owner, `sameOwner`, the request id, `issuedAt`, a `statementId` and the payload's SHA-256) and a MAC under the secret C gave R in this tunnel session's `auth_ok`. R's entry point in `lib/tunnel-client.ts` checks it before anything else (contract section 5, steps 1 to 8: shape, the MAC in constant time, the session, the clock, replay by statement id). A request from this machine that holds the local key, one through C's `/t/` browser proxy with any headers, a replay, and a statement from an earlier session are each refused, and nothing is stored. The secret lives only in the session object: never in `global.db`, a log or `cloud-config.json`. R writes the `REMOTE, your Tower · afx://<tower>/…` header itself: the Tower from the statement, which is verified, and the workspace and agent from the payload, which are what S says.
- **The receiver** (`peer/receiver.ts`, steps 9 to 16): accepted once (`peer_accepted`); the switch; the same owner; the payload's rules; the recipient, among the workspaces and agents on record whether or not its workspace is running (`resolveRemoteRecipient`; #2034: after a reboot a message arrives before any workspace runs, and is held `no-live-pty`, where a local send to a stopped workspace is refused); a grant (hold wins); this Tower's limits; then the message is persisted into the inbox and given one gate attempt, answered within 5 seconds. Delivery is the inbox's (section 7): a remote body is normalised (Decision 7) before it is stored, and reaches a terminal only through the render gate. Switching off, revoking a grant, or a hold grant that now covers it moves held messages from another Tower to held for release (`release_hold`) in the same transaction; a human's release stands.
- **The sender** (`peer/sender.ts`, `peer/outbox.ts`): S's refusals, in a fixed order, before any call (the switch, the registration, the relay, the four options, the size, an unknown Tower, the builder rule, the waiting cap). Then the message is persisted in `peer_outbox` with the exact payload bytes every retry sends, and queued for its peer. One relay call is in flight per peer, for the head of its queue only, so messages leave in acceptance order. A call a kept-alive connection dropped before any answer is made once more at once (`cloud-client.ts`, #2188), only when undici's diagnostics show a reused socket and no answer byte; a refusal that is not R's own, answering that repeat, holds the row with the same id (the first call may have arrived), and the two calls are two record rows. Otherwise retries back off from 5 seconds to 2 minutes; a message expires 30 days after it was sent. A message refused, or expired, after its send was answered `held` is told to the sending agent by one notice, stored in the transaction that ends the row (`onEndedLater`, then `noticeToSender` in `mailbox-wiring.ts`; #2034). A message waiting at S is never in `mailbox`, so the local drainer never types it and escalation never counts it.
- **The peer list** (`peer/peer-list.ts`, `peer/cloud-client.ts`): C's listing of the owner's other Towers, cached on disk with every name each has had, fetched within a call budget (at most one on-demand listing per 10 seconds per Tower, shared by every caller). This Tower's own name follows the listing's `self.slug`. Every call to C is made over `https:` only, or to loopback in tests; against any other cloud no call is made and the list reports no relay.
- **The switch and grants** (`peer/switch.ts`, `peer/grants.ts`): one switch for both directions. A switch nobody ever touched reads on (Spec 2402: `remote_messaging` 0 with no `remote_messaging_changed_at`, or no row, reads on); turning it off always records the time, and off always wins, under any registration. Default deny, with grants keyed by the peer Tower's id, never its name, at four scopes (one architect, a front door, a workspace's architects, everything). Turning the switch on and adding a grant require `humanApproved` (the CLI's `--a-human-explicitly-approved-this`) and are refused through the tunnel (`isOverTunnel`, `servers/peer-routes.ts`).
- **Storage** (migration v21, additive only, so held messages are never copied or rebuilt): `mailbox` gains `remote_tower_id`, `remote_message_id`, `remote_sender`, `remote_owner_email`, `release_hold` and `released_at`; the new tables are `peer_settings` (the switch and the cached listing's own fields), `peer_grants`, `peer_towers`, `peer_tower_names`, `peer_outbox`, `peer_answer_runs` (runs of `not-verified`, `cloud-error` or `clock-skew` answers, shown as marks on a peer), `peer_accepted` and `peer_records`. `peer/store.ts` is their only writer; `db/mailbox.ts` mirrors a remote `mailbox` row's state into `peer_accepted` in the same transaction.
- **Records** (`peer/records.ts`): both ends record every attempt and its outcome in `peer_records`, never with a body, statement, MAC or secret; floods are counted one row per sender, outcome, reason and minute. `afx peer log` reads it.
- **Surfaces**: `afx peer …` (`commands/peer.ts` over `servers/peer-routes.ts`); `afx inbox`'s three groups and `afx inbox release`; one line in `afx status` and a block in `afx tower status` (`GET /api/peer/status`, no call to C); the Peers section on the landing page's Machine tab (`GET /api/peer/panel`), shown by the Codev Cloud registration alone (Spec 2402: not by the switch, which now reads on untouched), whose one control is the coordinator's **Turn off for this machine**; and the dashboard's held-messages indicator, which shows three counts.
- **Tests**: layer A, inside porch's tests check, on temporary databases with an in-process receiver and injected clocks; layer B (`*.e2e.test.ts`, on demand) runs two built Towers against the stand-in over loopback (`__tests__/helpers/two-towers.ts`), the approved walkthrough among them (`peer-walkthrough.e2e.test.ts`); layer C, Playwright through `playwright.peers.config.ts` only, on a throwaway Tower.

#### The account's coordinator, capabilities and reads (Specs 2125, 2402)

**Location**: `peer/coordinator.ts` (holder observed, change log), `peer/coordinator-access.ts` (the rule: what the role may do here, and the yes bundle), `peer/consent.ts` (the view every display reads), `peer/coordinator-words.ts` (the may-sentence and the one display sentence, shared by routes, CLI and panel), `peer/reads.ts` (the projection, bounds, pages, cursor), `peer/deadline.ts`; `commands/coordinator-consent.ts` (connect's one line and `--deny-coordinator`, `allow`'s confirmation), `commands/machine.ts` and `machine-render.ts` (the reads); `GET/POST /api/peer/coordinator` and `GET /api/peer/read` in `servers/peer-routes.ts`; read shapes and bounds in `@cluesmith/codev-types`.

- **A role, stated per request.** Codev Cloud names at most one Tower per account its coordinator, set only in the owner's signed-in session. Each statement carries `fromTowerRoles` inside the MACed bytes, and each listing `roles` on `self` and every Tower; absent means none (an older cloud). R takes the role only from a verified statement, per request.
- **One grant model with capabilities.** A `peer_grants` row has a subject (`tower`, keyed by the peer's id, or `coordinator`), a capability (`mail`, `read`, `read-decisions`) and, for mail, a scope (now with `every-architect`, resolved at arrival) and a mode. Migration v27 rebuilt the table with DDL defaults that give every existing row today's meaning (a Tower's `mail` grant). The grants considered for a request are the sender's Tower grants plus, only when the statement says `coordinator` and `sameOwner` is true, what the rule below gives the role under the registration (`<server URL> <tower id>`) this Tower holds now. Authorization never reads the remembered holder (`peer_settings.coordinator_*`), which feeds display and `peer_coordinator_changes` only. A held remote row keeps the roles it arrived with (`remote_sender`), so the withdrawal rule re-checks it against role grants without asking who holds the role at delivery.
- **Connecting is the yes: a rule, not stored rows** (Spec 2402, replacing 2125's "consent stays on the machine"). `coordinatorAccess` in `peer/coordinator-access.ts` decides what the role may do here, read by every admission path (`grantsFor`, for mail, discovery, the reads and held mail) and every display, under the registration Tower holds now, first case that applies: no registration, nothing; a no (`deny`) recorded under it, nothing; any other answer (`allow`, `grant`) recorded under it, or any role grant stored under it, exactly what is stored, never widened, and nothing stored means nothing; otherwise the yes bundle (`COORDINATOR_BUNDLE`: `mail` to `every-architect`, deliver; `mail` to `manager`, deliver, Issue #2105; `read`; `read-decisions`), **not stored**. Nothing is written at connect, at upgrade or when the role moves, so there is no half-written state; a removal (a revoke, a workspace gone) never brings the bundle back once a choice is made. The switch is checked first and off always wins. Answers live in `peer_settings.coordinator_answer*` with their registration, so a no is to the role, not a Tower, and holds across restarts, upgrades and `--reauth`; a new registration starts from the bundle. `grant` and `revoke` for the role store the bundle first while the role has the default, in the same transaction, so a widening or a narrowing holds; a revoke never clears a no. `POST /api/peer/coordinator` names the registration (`REGISTRATION_CHANGED` if Tower holds another), refuses a body not declared `application/json` (`415`) and a browser request not `same-origin` (`403 CROSS_SITE`). `deny` is anyone's and is accepted through the tunnel (the Peers panel's **Turn off for this machine**), and always records; `allow` needs `humanApproved` and is refused through the tunnel, like `afx peer on`, and does not touch the switch. Tower fetches its listing once after each `auth_ok` that states a relay, within the existing call budget, so displays can name the coordinator; admission never reads the listing.
- **Reads are queries.** `what` is `machine`, `agents` or `decisions` in a `query` payload, through the same entry point, receiver checks, query limit (10 answered a minute per peer) and records (`peer_records.query_what`, `answer_size`, `admitted_by`) as discovery. One projection answers a peer and the local `GET /api/peer/read`, so the shapes cannot drift: an allowlist filled field by field from Tower's own records, bounded and cleaned before encoding. The asker validates every page strictly and refuses an answer whole, naming the field; a field it does not know is dropped, never refused, so a field a newer Tower adds (an item's `kind`, `recommended` and `impact`, Issue #2435; an item's `firstSeenAt`, a workspace's `ownWords` and an agent's `stuck`, Issue #2449; each optional in the rules) reaches an older Tower as nothing, and its absence from an older one checks. A read R cannot build within 4 seconds is refused `busy` with `retryAfterSec`, inside the contract's 5-second answer deadline.
- **Pages.** The 64 KiB answer cap does not rise, so every read is paged by entries (workspaces by path; architects, builders and decision items inside one). A page that is not the last carries `next`, a base64url cursor naming the last entry sent, signed with HMAC-SHA-256 under `peer_settings.read_cursor_key` (made once, `INSERT … ON CONFLICT DO NOTHING`) for the asking Tower (its id is in the MAC, not the record, so a cursor works for no other peer) and valid 10 minutes either way; the grant check runs on every page. A decisions cursor carries the file's version, and a changed file restarts that workspace (`restarted: true`). A workspace's own fields go on every page of it, so a list on the workspace is bounded to leave room for one entry at its bounds (`ownWords`: at most 3). The asker (`Sender.read`) follows at most 10 pages and joins them (`joinReadPages`); a refusal midway is an incomplete read, exit 1.

#### The Machine Manager over the wire (Issue #2105)

**Location**: `peer/contract.ts` (the payload address), `peer/grants.ts` and `peer/store.ts` (the `manager` scope), `peer/receiver.ts` and `peer/discovery.ts`, `peer/sender.ts` (`peer-too-old`), `peer/consent.ts` (the may-sentence's composition), `db/migrations.ts` (v38).

- **On the wire** the Machine Manager is `{ "kind": "machine-manager" }`, exactly one key, as `to` and as `from`; R writes it `afx://<tower>/manager` in the REMOTE header and the reply line. Codev 4.0.0's `site-manager` kind is still refused `not-addressable`, with a detail naming the older sender.
- **One scope covers it.** `peer_grants.scope = 'manager'` (no workspace, no architect, like `all` and `every-architect`; no CHECK constraint, so no shape change). No other scope covers the Machine Manager, `all` included, so no grant made before #2105 widens. R finds the recipient in machine scope; this Tower running none, or it being off, is refused `no-such-agent` (never held where nothing will deliver it); a stopped or starting one is held with its hold note. The row is a machine-scope `mailbox` row, agent `manager`, through the inbox and render gate.
- **Its outgoing mail** is a `peer_outbox` row with sending workspace `unknown` (the column is `NOT NULL`), told apart by `from_address = 'manager'`, which no agent can have; its notices go to its own mailbox in machine scope, and `GET /api/peer/outbox?scope=machine` lists them. No workspace's list or count includes them.
- **An older receiving Tower is inferred from its answer** (`PeerInferredAnswerReason` `peer-too-old`, by `peer`): `not-addressable` to a payload whose `to` is the Machine Manager, or `malformed` to one carrying it at all. A Tower of this version never gives either to a payload this version built, because encoder and reader are one module, tested to agree. No probe call, no wire version.
- **Discovery says it in a top-level field** (`manager`: `reach` yes with `live`, or no with `no-grant` / `no-such-agent`), never in `addresses`, which an older asker refuses whole when an entry falls outside its address rule. An answer without the field comes from an older Tower (`peer-too-old` in `afx peer show`). The field is never trimmed by truncation.
- **Migration v38 is data-only**: where the role has a stored mail grant to `every-architect` or `all` and no `manager` one, it writes one role `manager` grant under the most recently updated source's registration (hold if any source under it holds; created and updated times spanning those sources, so the sentence keeps its date), so a coordinator a person already said yes to is not asked again. `peer_grants` keys a role grant without its registration, so there is at most one. It never touches a Tower grant or any other row. The Codev before it cannot read a `manager` row (its store throws), so every peer route fails there until it is removed or the Tower goes forward again: checked against that build, recorded in the command reference.

## Installation Architecture

**Entry Point**: `INSTALL.md` - Instructions for AI agents to install Codev

**Installation Flow**:
1. **Prerequisite Check**: Verify consult CLI availability
2. **Directory Creation**: Create `codev/` structure in target project
4. **Skeleton Copy**: Copy protocol definitions, templates, and agents
5. **Conditional Agent Installation**:
   - Detect if Claude Code is available (`command -v claude`)
   - If yes: Install agents to `.claude/agents/`
   - If no: Agents remain in `codev/agents/` (universal location)
6. **AGENTS.md/CLAUDE.md Creation/Update**:
   - Check if files exist
   - Append Codev sections to existing files
   - Create new files if needed (both AGENTS.md and CLAUDE.md)
   - Both files contain identical content
7. **Verification**: Validate installation completeness

**Key Principles**:
- All Codev files go INSIDE `codev/` directory (not project root)
- Agents installed conditionally based on tool detection
- AGENTS.md follows [AGENTS.md standard](https://agents.md/) for cross-tool compatibility
- CLAUDE.md provides native Claude Code support (identical content)
- Uses local skeleton (no network dependency)
- Preserves existing CLAUDE.md content

Provider-native skills are the intentional exception to runtime-only framework
resolution: Claude and Codex discover skills only from root
`.claude/skills/` and `.codex/skills/`, so `codev init` materializes both from
the embedded package skeleton. `codev adopt` and `codev update` backfill
missing skills independently for each provider and treat an existing complete
skill directory as user-owned, never overwriting it. The two shipped provider
trees are physical mirrors guarded by recursive path-and-byte parity tests;
reviewed provider-specific skills must be named in the test's exception
allowlist.

**Configuration layers** (`lib/config.ts`). `loadConfig(workspace)` merges, lowest first: the
defaults, the workspace's framework cache's `config.json`, `~/.codev/config.json`,
`.codev/config.json`, `.codev/config.local.json`. The machine's settings (`tower.*`,
`machineManager`, `shell.machineManager`, machine shells, `mailbox`, `peer`) have two layers only,
the defaults and `~/.codev/config.json`: `loadMachineConfig()`, or `loadMachineLayers()` for a reader
that checks its own section and must not fail on another's. Never read them with
`loadConfig(homedir())`, which gives a framework named there a say. The cache directory is
`getFrameworkCacheDir(workspace)` (`lib/skeleton.ts`), computed for the workspace asked about and
never remembered (Issue #2291): one remembered value had let the last workspace resolved decide for
the others and for the machine.

## Key Design Decisions

### 1. Context-First Philosophy
**Decision**: Natural language specifications are first-class artifacts

**Rationale**:
- AI agents understand natural language natively
- Human-AI collaboration requires shared context
- Specifications are more maintainable than code comments
- Enables multi-agent consultation on intent, not just implementation

### 2. Self-Hosted Development
**Decision**: Codev uses Codev to develop itself

**Rationale**:
- Real-world usage validates methodology
- Pain points are experienced by maintainers first
- Continuous improvement from actual use cases
- Documentation reflects reality, not theory

### 3. Tool-Agnostic Agent Installation
**Decision**: Conditional installation - `.claude/agents/` (Claude Code) OR `codev/agents/` (other tools)

**Rationale**:
- **Environment detection** - Automatically adapts to available tooling
- **Native integration** - Claude Code gets `.claude/agents/` for built-in agent execution
- **Universal fallback** - Other tools (Cursor, Copilot) use `codev/agents/` via AGENTS.md
- **Single source** - `codev/agents/` is canonical in this repository (self-hosted)
- **No lock-in** - Works with any AI coding assistant supporting AGENTS.md standard
- **Graceful degradation** - Installation succeeds regardless of environment

**Implementation Details**:
- Detection via `command -v claude &> /dev/null`
- Silent error handling (`2>/dev/null || true`) for missing agents
- Clear user feedback on installation location
- Test infrastructure mirrors production behavior

### 4. AGENTS.md Standard + CLAUDE.md Synchronization
**Decision**: Maintain both AGENTS.md (universal) and CLAUDE.md (Claude Code-specific) with identical content

**Rationale**:
- AGENTS.md follows [AGENTS.md standard](https://agents.md/) for cross-tool compatibility
- CLAUDE.md provides native Claude Code support
- Identical content ensures consistent behavior across tools
- Users of any AI coding assistant get appropriate file format

### 5. Multi-Agent Consultation by Default
**Decision**: SPIR and ASPIR default to consulting GPT-5 and Gemini 3 Pro

**Rationale**:
- Multiple perspectives catch issues single agent misses
- Prevents blind spots and confirmation bias
- Improves code quality and completeness
- User must explicitly disable (opt-out, not opt-in)

#### Consult Architecture

The `consult` command (`packages/codev/src/commands/consult/index.ts`) is a **CLI delegation layer** — it does NOT call LLM APIs directly. Instead, it spawns external CLI tools as subprocesses:

```
consult -m gemini spec 42
  → spawns: agy --print --sandbox --add-dir <workspace> "<role + query>"

consult -m codex spec 42
  → runs:   codex mcp list --json  (same binary, cwd = workspace; names only, #2021)
  → spawns (via @openai/codex-sdk): codex exec --experimental-json --model gpt-5.6-sol --sandbox read-only
            --cd <workspace> --config model_instructions_file=<tmpfile> --config features.apps=false
            --config features.plugins=false --config mcp_servers.<each listed>.enabled=false
            [Windows, no user selection: --config windows.sandbox="unelevated"]  (prompt on stdin, #2037)
  → after the stream: counts command_execution items; a review that could not read the
    workspace fails (no review file), see "Codex blind-run rule" below

consult -m claude spec 42
  → spawns: claude -p --output-format stream-json --verbose --tools Read,Glob,Grep
            --permission-mode dontAsk --setting-sources "" --strict-mcp-config
            --no-session-persistence --system-prompt-file <0600 role file> --add-dir <sandbox>
            --settings '{"permissions":{"blockFileToolReadsOutsideWorkingDirectories":true,
                         "deny":["Read(//<claude config dir>)","Read(//<claude config dir>/**)"]}}'
            env: CLAUDE_CODE_TMPDIR=<sandbox>/claude-tmp-*, CLAUDE_CODE_DISABLE_AUTO_MEMORY=1  (prompt on stdin, #2021)
```

**Codex blind-run rule (#2037).** A codex reviewer that cannot start commands answers "could not
read" with a non-blocking `VERDICT: COMMENT`, and porch would pass the phase on it. The lane now
tallies `command_execution` items (`codex-commands.ts`): any command with an exit code counts as
ran; `failed`/`declined` with none as rejected. Every command rejected fails the consultation on any
platform. A code review (`impl`, `pr`, `integration`: prompts that do not carry the code) that ran
no command fails outright on Windows; elsewhere one `codex sandbox -P :read-only` read with the
review's own `--config` overrides (`probeCodexSandboxRead`) decides: refused fails the review,
works or cannot run keeps it with a warning. The read is not used on Windows because `codex
sandbox` and a review take different paths there (measured on the runners: `codex sandbox` read
with no selection, where a review refuses every command); `codev doctor` on Windows uses it only
as a check of the sandbox mechanism and says so. The zero-command case
exists because Codex emits a command's `Begin` only after its process starts, so a command refused
at spawn (the Windows "blocked by policy" case) leaves no item. A failed consultation discards the
output file, and porch re-emits the missing lane rather than advancing. The Windows sandbox
selection itself lives in `consult/windows/codex-sandbox.ts` (Platform Layer layout): the lane
passes `unelevated` only when neither the user's nor the project's Codex config selects one.

**Model configuration** (top of `index.ts`):

| Model | CLI Binary | Role Injection | Key Env Var |
|-------|-----------|----------------|-------------|
| gemini | `agy` (Antigravity CLI; resolved real bin, not the IDE symlink) | Folded into the prompt (role + query) | OAuth / subscription (no API key) |
| codex | the Codex CLI bundled in `@openai/codex-sdk`, or `consult.codexPath` | Temp file via `model_instructions_file`. Apps, plugins and every listed MCP server are off for the run (#2021) | The stored `codex login`, or `CODEX_API_KEY`; `OPENAI_API_KEY` is ignored. No `apiKey` is passed to the SDK |
| claude | the installed `claude` CLI (`CODEV_CLAUDE_BIN` pin, else `PATH`; floor 2.1.323, the first with the read block that keeps Read/Glob/Grep inside the workspace and sandbox dir, #2021) | Role + claude-lane capability note via `--system-prompt-file` | The CLI's own login (subscription for most). `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` are withheld unless `consult.claudeAuth: "api-key"`: a billing guarantee, not secrecy (the reviewer can still Read the workspace `.env`). Caps: `consult.claudeMaxTurns` (200) and `consult.claudeMaxBudgetUsd` ($25) |

**Query building**: Five subcommands (`pr`, `spec`, `plan`, `impl`, `general`) each build a prompt that includes the spec/plan/diff content plus a verdict template (`VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]`). PR diffs truncated to 50k chars, impl diffs to 80k chars.

**Role resolution** uses `readCodevFile()` with local-first, embedded-skeleton-fallback:
1. `codev/roles/consultant.md` (local override)
2. `skeleton/roles/consultant.md` (embedded default)

**Porch integration**: Porch's `next.ts` spawns 3 parallel `consult` commands with `--output` flags, collects results, parses verdicts via `verdict.ts` (scans backward for `VERDICT:` line, defaults to `REQUEST_CHANGES` if not found).

**Consultation feedback flow** (Spec 0395): Consultation concerns and builder responses are captured in the **review document** (`codev/reviews/<project>.md`), not in porch project directories. The builder writes a `## Consultation Feedback` section during the review phase, summarizing each reviewer's concerns with one of three responses: **Addressed** (fixed), **Rebutted** (disagreed), or **N/A** (out of scope). This is prompt-driven — the porch review prompt and review templates instruct the builder to read raw consultation output files and summarize them. Raw consultation files remain ephemeral session artifacts; the review file is the durable record. Specs and plans stay clean as forward-looking documents.

**Claude lane (Spec 1912)**: `consult -m claude` runs the user's installed `claude` CLI, not the Agent SDK (Spec 0103's SDK lane is gone, and so is the dependency). Before the review it runs three local preflights, none of them a model call: binary resolution, `--version` against `CLAUDE_MIN_VERSION`, then `claude auth status --json` with the child's own env. The shared primitives live in `packages/codev/src/lib/claude-cli.ts`, which `codev doctor` reuses. The child env drops every Claude Code session marker (`isClaudeSessionMarker` from `lib/agent-env.ts`), which is how the nested-session guard is handled; consult's own `process.env` is never mutated. Read-only is a session property: `--tools` leaves only Read/Glob/Grep, and the lane fails and kills the child if the stream's `system/init` event lists any other tool. Every failure is loud, with no fallback to the SDK or to an API key. The `[CLAUDE] binary:` and `[CLAUDE] auth:` lines go to stderr, and stdout carries only the review text.

### 6. Single Canonical Implementation (TypeScript agent-farm)
**Decision**: Delete all bash architect scripts; TypeScript agent-farm is the single source of truth

**Rationale**:
- **Eliminate brittleness** - Triple implementation (bash + duplicate bash + TypeScript) caused divergent behavior
- **Single maintenance point** - Bug fixes only needed once
- **Type safety** - TypeScript catches errors at compile time
- **Rich features** - Easier to implement complex features (port registry, state locking)
- **Thin wrapper pattern** - Bash wrappers just call `node agent-farm/dist/index.js`

### 7. Global Registry for Multi-Workspace Support
**Decision**: Use `~/.agent-farm/global.db` (SQLite) for cross-workspace coordination

**Rationale**:
- **Cross-workspace coordination** - Multiple repos tracked simultaneously
- **Terminal session persistence** - Session metadata survives Tower restarts
- **File locking** - Prevents race conditions during concurrent operations
- **Stale cleanup** - Automatically removes entries for deleted workspaces

> **Historical note** (Spec 0008, Spec 0098): Originally allocated deterministic 100-port blocks per repository. After the Tower Single Daemon architecture (Spec 0090), per-workspace port blocks became unnecessary and were removed in Spec 0098. The global registry now tracks workspace metadata and terminal sessions instead.

### 8. Request Authentication in Tower: the Shared Local Key
**Decision**: Every non-public Tower route — HTTP and WebSocket upgrades alike — requires the shared local key (`~/.agent-farm/local-key`, generated by Tower at boot, mode 0600), compared in constant time and failing closed (advisory GHSA-xvjp-7748-v88v, PR #1421, merged 2026-08-18).

**How the key travels**:
- **CLI / SDK / VS Code extension** read the file directly (possession proves same-OS-user) and present it as the `codev-tower-key` header, or a `codev-key.<KEY>` WebSocket subprotocol token
- **Browser pages** cannot read files, so Tower injects `window.__CODEV_TOWER_KEY__` into the HTML shells it serves same-origin; those shells strip `Access-Control-Allow-Origin` so a cross-origin fetch can never read the key, and a Host allowlist blocks DNS rebinding
- **Public allowlist is deliberately narrow**, and every entry is one of two kinds. (1) A path a *browser navigation* reaches, which cannot attach a header: the dashboard shell and its static assets, the annotator shell + vendor files (iframe / `<script>` / `<link>` loads), and `GET /api/tunnel/connect/callback` — the cloud OAuth redirect, which is nonce-authenticated instead (single-use, 5-min TTL, mintable only by an authenticated `POST /api/tunnel/connect`; #1570). (2) A keyless probe that SDK and CLI clients ask to learn whether a Tower is up and which version it runs, including clients that hold no key (VS Code before a local key exists, the startup ownership guard, `codev doctor`): `/health`, `/health/live` (#1977) and `/api/version`. They report liveness, version and counts, never a secret. Everything else under `api/` and `ws/` requires the key. `BRIDGE_MODE` refuses to start without a key at all
- **Reviewing a carve-out** means enumerating the header-less entry points, not just walking the API surface: #1421's 3-way consult and architect review both walked the routes and still missed the OAuth redirect, 401ing every fresh cloud registration until #1570

**Complementary controls that predate the key** (still in force): `/api/tunnel/*` rejects tunnel-borne requests outright (PR #1374), and `via=tunnel/local` attribution logs every proxied request. The cloud edge (codevos.ai) still owns *remote user* authentication; the local key authenticates *local* actors to their own Tower.

**Tunnel-borne requests are stamped local** (#1586, PR #1588): `TunnelClient` runs inside the Tower process and is itself a local actor, so it strips any inbound `Host`, key, or proxy-marker headers from cloud-proxied requests and stamps `Host: localhost:<port>`, the tunnel marker, and the local key. The key check stays the single choke point (no tunnel exemption, `/api/tunnel/*` refusal unchanged), and the remote browser, once past cloud-edge auth, receives the same injected local key a local browser does; per-session scoping/revocation is tracked in #1589. A host's page on Codev Cloud, which is not given the key, reaches a terminal socket by that stamped key and its `Origin` (Issue #2403, invariant 9).

> **Superseded ruling** (issue #1375, 2026-08-09): Tower briefly had an explicit no-internal-auth-by-design position — localhost binding as the local boundary, the cloud edge as the remote one. Security advisory GHSA-xvjp-7748-v88v reversed it nine days later: localhost binding proves same-*machine*, not same-actor, and any local process could reach every management route. The key model above is the current authority; the trust boundary honesty to preserve is that browser-path key delivery still relaxes "same user" to "same machine reaching loopback."

## Integration Points

### External Services
- **GitHub**: Repository hosting, version control (default forge)
- **AI Model Providers**:
  - Anthropic Claude (Sonnet, Opus)
  - OpenAI GPT-5
  - Google Gemini 3 Pro

### External Tools
- **Claude Code**: Native integration via `.claude/agents/`
- **Cursor**: Via AGENTS.md standard
- **GitHub Copilot**: Via AGENTS.md standard
- **Other AI coding assistants**: Via AGENTS.md standard
- **Consult CLI**: For multi-agent consultation (installed with @cluesmith/codev)

### Forge Concept Commands (Spec 589)

All interactions with the repository hosting platform (GitHub by default) are routed through **forge concept commands** — configurable external processes that produce JSON on stdout. This abstraction enables non-GitHub repository support.

**Rule (demoted from arch-critical, still binding):** when new forge behavior is needed, add a **dedicated concept** — never bolt environment flags onto an existing shared one. (Example: `issue-search` was added as its own concept instead of widening `issue-list`.)

**Core module**: `src/lib/forge.ts`
- `executeForgeCommand(concept, envVars, options)` — async dispatcher
- `executeForgeCommandSync(concept, envVars, options)` — sync variant
- `loadForgeConfig(workspaceRoot)` — loads `.codev/config.json` forge section
- `validateForgeConfig(config)` — validates concept overrides

**Configuration**: `.codev/config.json` `forge` section maps concept names to shell commands. Set to `null` to disable a concept. Omit to use the default (`gh`-based) command.

**21 concepts** (`KNOWN_CONCEPTS`): `issue-view`, `pr-list`, `issue-list`, `issue-search`, `issue-comment`, `pr-exists`, `recently-closed`, `recently-merged`, `user-identity`, `team-activity`, `on-it-timestamps`, `pr-create`, `pr-merge`, `pr-search`, `pr-view`, `pr-diff`, `auth-status`, `repo-archive`, `commit-checks`, `workflow-runs`, `overview-bundle`.

**How the overview fetches (Spec 1647).** `OverviewCache` (`src/agent-farm/servers/overview.ts`) fills the overview's four forge-backed sections either **bundled**, with `overview-bundle` called once per half per workspace (input `CODEV_OVERVIEW_SECTIONS`: `open` returns `{prs, issues}`, `recent` returns `{recentlyClosed, recentlyMerged}` and also takes `CODEV_SINCE_DATE`; each section an array under its constituent's contract or `null` when that section alone failed), or with the **four calls** `pr-list`, `issue-list`, `recently-closed` and `recently-merged`, each cached on its own. `resolveOverviewPlan()` in `src/lib/forge.ts` decides from configuration alone, never as a runtime fallback: bundled when `overview-bundle` resolves to a command and either the project overrides it or no constituent is overridden or disabled. gitlab, gitea, linear and jira disable `overview-bundle`, the hybrids for correctness, since their issues come from the tracker. The bundle is two plain cache entries on the same `cachedFetch` path as the four calls: the `open` half at the list TTL, invalidatable, and the `recent` half at the search TTL, which `invalidate()` never touches; the half is part of the single-flight key. A failed half blanks its two sections until the failure window passes, or after a rate limit until the suspension lifts; it is never retried as separate calls. `src/lib/overview-budget.ts` is the dependency-free owner of the TTLs, the invalidation debounce and `projectHourlyForgeCalls()`; the cache and `codev doctor`'s `overview` line read the same numbers, so the projected calls per hour cannot drift from what the cache does. **Shared builds (#2036).** Building is synchronous filesystem work on Tower's event loop (config re-reads, builder discovery, artifact scans; about 20 ms for a large workspace), and an `overview-changed` broadcast makes every connected window ask for the same workspace at once. `getOverview` therefore shares a build per workspace and active set while it is in flight and for `SHARED_BUILD_REUSE_MS` (1 s) after it settles. Sharing only the in-flight build does nothing, because with the forge sections in memory the build has no real asynchronous gap. `invalidate()` and every `overview-changed` broadcast (`tower-server.ts` `broadcastNotification` → `dropSharedBuilds()`, which also drops the site agents read's build, Spec 2045) drop all shared builds, so the refetch a broadcast triggers always builds from state after the change. Each caller gets its own copy of the top level and the builder rows, which `handleOverview` enriches per request.

**Gate PR state (Spec 1229).** The overview judges each live builder's waiting gate with the same rule as porch (`lib/pr-state.ts`), in `applyGatePrOverlay`. The PR's state comes from four sources, tried in this order:

1. the open-PR list already fetched;
2. the recently-merged list already fetched;
3. a per-Tower PR-state cache;
4. only then one `pr-view` (`readPrState`), single-flight per workspace and PR, on the backend's `pr-view` budget.

A PR in both lists is merged (a merge is final, and the open list may predate it). The cache keeps `merged` answers for the Tower process, `closed` until the PR is back in the open list, and `open` for an hour (`OPEN_PR_STATE_TTL_MS`), so a merge the recently-merged list never showed is still read in time. A failed read is kept for one list period. While the budget is suspended, no read is made and the state is `rate-limited until <T>`. So each builder PR costs at most one `pr-view` per Tower run, or one an hour while it reads open, the bound `codev doctor`'s `overview` line states (`describePrViewBound`). The overlay also sets `blocked`, `blockedGate`, `prReady`, `pr.state` and `pr.merged` (the forge's word), plus `gatePrNote` and `prGatePr`. The builder card, the attention list, `afx status` and the machine read take those fields rather than reading the file again. `peekForgeFacts` exposes the cache without dispatching a read.

**Environment variables**: Each concept receives `CODEV_*` env vars (e.g., `CODEV_ISSUE_NUMBER`, `CODEV_PR_NUMBER`) that the command uses to parameterize its output.

**Providers** (`getProviderPresets()`): `github` (default), `gitlab`, `gitea`, and two **hybrid** trackers, `linear` (spec 719) and `jira` (Jira Cloud via Atlassian's `acli`, #1740). A hybrid serves only the issue concepts; every PR concept, `pr-create` included, falls through to the `gh` default because the code still lives on GitHub. `isHybridProvider()` is the one predicate for that, used by `codev doctor` to report both the tracker's and `gh`'s login. Non-concept `forge.*` keys are provider **settings** passed to scripts as `CODEV_<KEY>` (`linear-team`, `jira-site`, `jira-project`); `PROVIDER_SETTINGS` lists them so validation can tell a setting from a typo'd concept.

**Issue ids are a number or a tracker key** (`ENG-123`, #1740). The key grammar lives once on the codev side (`src/lib/issue-id.ts`, twinned in `apps/vscode/src/issue-id.ts` and `apps/web/src/lib/issueIds.ts` with sync notes), and spawn canonicalizes keys to upper case so worktrees, branches, porch state and artifacts share one spelling. Anything that recovers an id after spawn (worktree names, role ids, porch cwd detection, PR tags) must accept both shapes and try the **numeric forms first**: `bugfix-200` is itself key-shaped. Tower reports the workspace's shape as `OverviewData.issueIdKind` (`'number' | 'key'`, from the provider; omitted when the issue concepts are hand-overridden), and clients gate key input on it. The overview prefers the builder's stored `builders.id` (its terminal role id) over parsing the directory name, because an issue-less spawn's base64url short id can look like a key (`maintain-Ab-3`).

### Two remote-command paths into an editor surface (Spec 1401)

Tower has **two** ways for an external controller to drive an editor, and picking the wrong one
is the mistake this note exists to prevent.

| | `/api/command` (Spec 1189) | `/api/canvas/*` (Spec 1401) |
|---|---|---|
| Shape | Broadcast a canonical **verb** to every SSE subscriber | Resolve **one** registered canvas view and address it |
| Answer | `{ok:true}` unconditionally, even with no provider listening | The resolved target, or `no-canvas` (404) / `invalid-request` (400) |
| State | Stateless relay | In-memory registry of live views, heartbeat lease |
| Use it when | Any provider may act; nobody needs to hear whether one did | The caller must know a target existed, or several could match |

**Rule:** if a new remote feature needs to report that nothing was there to receive it, or to
choose among several candidate surfaces, it belongs on the canvas-style path — the broadcast
relay cannot express either, and bolting a reply onto it would change its contract for every
existing verb.

**Canvas channel specifics.** `packages/codev/src/agent-farm/servers/canvas-relay.ts` owns the
route family; hosts register per **view** (a panel, not a document), heartbeat a lease, and
filter the broadcast SSE by their Tower-minted `viewId`. Liveness and recency are tracked
separately: any heartbeat extends the lease, but only focus or a delivered command advances the
most-recently-active stamp used for targeting. Command delivery deliberately does **not** extend
the lease — delivery is fire-and-forget and proves nothing about the host still being alive.

The command vocabulary lives in `@cluesmith/codev-types` (`canvas-command.ts`) as a closed union;
Tower, the sdk and the canvas package each keep a local `satisfies`-bound copy of any runtime list
because codev-types is type-only for all three.

### Stream Deck ↔ VSCode shared-selection coherence (Spec 1410)

The deck is a remote and VSCode is the screen, bound by **one shared selection**. Two surfaces have
*different* anchors, and keeping them equal is the invariant future deck/vscode work must preserve:

- **Row 1/Row 2 keys** act on the deck's shared cursor (`selectedBuilder()`); the **review dials**
  act on VSCode's *focused* editor / MRU canvas. They stay the same builder because (a) a Row 1 press
  is *select + open* in one gesture, and (b) focusing a builder artifact fires the **`builder-active`
  activity hook** → deep link → the deck's `syncToBuilder`. Spec 1410 extends that back-sync to a
  focused **canvas** (`preview-provider.ts`, resolving the owner by worktree-path prefix), not only a
  diff (`announceActiveBuilderFromEditor`) — so canvas focus moves the deck selection too. The hook is
  personal-config (`~/.codev/config.json`, `activityHooks`), so the VSCode→deck direction is opt-in.
- **Review feedback is mode-neutral at the deck, mode-routed in VSCode.** A diff-dial press relays
  `feedback-file`/`feedback-hunk`/`feedback-selection`; VSCode forwards immediately or enqueues per the
  `codev.diffCodelensMode` workspace setting, and `send-queue` flushes. **All queue mutations go through
  `ReviewQueueStore`** (the single source of truth, Spec 1037) — never a parallel path — so every surface
  reflects deck-driven changes. Tower only *reads* the queue file to project the count.
- **Overview wire (`OverviewData`)** carries `queuedFeedback: Record<builderId, count>` (a per-builder
  **map**, never a scalar — the deck badge and #1049's Attention rollup both index it) and
  `feedbackMode: 'forward' | 'queue'` (per-workspace scalar, read from `.vscode/settings.json`,
  single-folder-workspace only, defaults to `forward`).
- **Open Architect Terminal key (Spec 1463)** — a Row-2 key that opens an architect's terminal via
  `open-architect-terminal` (relay → `codev.openArchitectTerminal`). Two PI modes: `builder` (default,
  the selected builder's `spawnedByArchitect`; inert when none) and `main`. **The deck delegates the
  `main`-else-first resolution policy to VSCode** (which already special-cases the literal `'main'` in
  `openArchitectTerminal`), so it fires a name and never consumes `OverviewData.architects` (the
  live-architect view) — one policy, one home. Two accepted residuals follow from the fire-and-forget
  relay: in `main` mode when `main` is absent VSCode opens the first live architect while the face still
  reads `Main`; and a live registration behind a dead PTY resolves fine. The face renders the resolved
  architect name (the safeguard shown before a press), and because `resolve()` is shared by the
  press path and the render path, that safeguard is **structural** — face and action can't drift,
  there is one resolution. The lesson for the next key: **avoiding** the live-architect dependency
  (fire a name, delegate policy to VSCode) beat handling it — the registry failure modes are simply
  not this key's problem. Don't reach for `OverviewData.architects`. Paired-renamed with the builder key
  (`Open Builder Terminal` / `Open Architect Terminal`); **the Elgato UUID is the stable identity**, so
  renaming `Name`/face never orphans an already-placed key. Prerequisite: #1406 (spawn mis-attribution)
  can make `builder` mode summon the wrong architect until fixed.

### Internal Dependencies
- **Git**: Version control, worktrees for builder isolation
- **Node.js**: Runtime for agent-farm TypeScript CLI
- **Bash**: Thin wrapper scripts and test infrastructure
- **Markdown**: All documentation format
- **YAML**: Protocol configuration
- **JSON**: State management and configuration

### Optional Dependencies (Agent-Farm)
- **node-pty**: Native PTY sessions for dashboard terminals (compiled during install, may need `npm rebuild node-pty`)

### IDE prefix forward (Issue #1668)

Tower forwards a fixed `/ide/` prefix to a **single** local VS Code server-web process — plain
HTTP in `tower-routes.ts` and a **raw bidirectional WebSocket pipe** in `tower-websocket.ts`
(Tower never parses those frames; they are VS Code's own remote protocol, not Tower's PTY
bridge). The target workspace is chosen per browser connection via `?folder=<abs path>`; one
server serves any folder. Tower passes the server no default folder: it manages several
workspaces, so no single default makes sense (owner ruling, 2026-10-21, retired `--default-folder`). Forwarding code lives in `servers/ide-forward.ts`; lifecycle
(spawn / stop / status / boot-reconcile / on-demand respawn) in `servers/ide-server.ts`.

- **Auth**: the forward is a *post-auth* handler behind Tower's existing key choke point. HTTP
  passes `isRequestAllowed`; the WS upgrade calls the swappable seam `isForwardAuthorized`
  (Host + `codev-tower-key` header — the credential `TunnelClient` stamps on tunnel-borne
  requests, #1588) because the dashboard's subprotocol-key path doesn't fit a vanilla workbench
  socket. `/ide/` is **never** a public route. The seam is the #1589 swap point. There is **no
  per-folder authorization**: the server has no per-folder isolation, so Tower's key is the
  whole boundary for the forward.
- **Two auth boundaries, both kept**: Tower's key guards the forward path; the IDE server's
  **connection token** (`--connection-token-file`, `~/.agent-farm/ide-connection-token`) guards
  direct `127.0.0.1:<port>` access that skips Tower. The forward injects that token as a
  `vscode-tkn` cookie (merging, never clobbering) because the server's `Set-Cookie Path=/ide`
  never matches the external `/t/<tower>/ide/` through the relay.
- **Header hygiene**: strip `x-forwarded-port` / `x-original-host` and Tower-internal
  `codev-tower-key` / `codev-web-key` / `x-codev-tunnel-proxy`; rewrite `Host` to loopback;
  preserve `Cache-Control` / `ETag` (the workbench boot is a large, per-version-cacheable asset
  set); stamp `x-forwarded-host` / `-proto` / `-prefix` from the cloud config's public authority
  only when tunnel-borne.
- **Management API**: `POST/DELETE/GET /api/ide` (driven by `afx ide start|stop|status`) is
  local-only — blocked from the tunnel like `/api/tunnel/*` because it spawns/kills a process.
- **Dashboard availability signal (Issue #1914)**: the dashboard never polls `/api/ide`. It reads
  `ide: { available, viaTunnel }` from `GET /api/status` (`ideAvailability` in `ide-server.ts`, no
  `lsof`): local = record present (the cookie mint respawns a dead server), tunnel-borne = record
  present AND the port accepts a connect (no mint over the tunnel). `viaTunnel` comes from Tower's
  own marker and selects the open path: locally mint then navigate; over the tunnel navigate
  straight to `./ide/?folder=…`, always relative to `location.href` (never a stored slug), carrying
  no key or cookie. The public prefix (for the `x-forwarded-prefix` stamp and the cookie
  Path alike) comes from the relay-stamped inbound `x-forwarded-prefix` on a tunnel-borne request
  when it matches `^/t/[A-Za-z0-9._-]+/ide$` (it tracks a cloud-side rename at once), else from
  the stored `tower_name`, which is used only if it matches `^[A-Za-z0-9._-]+$`
  (`getPublicAuthority`). `tower_name` holds the cloud's slug: it is set from the redeem response
  and refreshed from `auth_ok` on every reconnect (#1871), so it trails a rename only until the
  tunnel next reconnects (the cloud does not close the session on rename).
- **State**: a Tower-managed `~/.agent-farm/ide-server.json` record (`{prefix, port, serverPath,
  pid}`, plus optional `serverVersion`, `extensionsDir`, `sidebarVersion` from Spec 1789; legacy
  records without them still parse, and a retired `defaultFolder` is ignored), the `cloud-config.json` pattern — **no
  config file, no `global.db` change**. Live PID is discovered by port. `codev/` and
  `codev-skeleton/` are unaffected (this is product code).
- **npm distribution (Spec 1789)**: the server ships as `@cluesmith/codev-ide` (bin
  `codev-ide-server`, per-platform `optionalDependencies`); `@cluesmith/codev` embeds the sidebar
  vsix (`ide-extension/{codev-vscode.vsix,manifest.json}`, built from `apps/vscode` by the codev
  build). No npm dependency in either direction; the server tree ships no copy of the sidebar.
- **CLI-side discovery**: `afx ide start` resolves the server in the user's shell (`--server-path`,
  then `PATH`, then the sibling `@cluesmith/codev-ide` of the running codev install, then
  `npm root -g`) and sends the path to Tower, because the daemon's environment can predate the
  install. It returns the bin link, not its realpath, so an in-place `npm i -g` upgrade lands on
  the next respawn. `afx ide install` runs npm in the CLI too; Tower never exposes it.
- **Preflight (`spawnIdeServer`)**: before touching a running server, Tower checks
  `--version` line 1 against `IDE_SERVER_MIN_VERSION` (`lib/ide-version.ts`), then installs the
  embedded vsix into the Tower-owned `~/.agent-farm/ide-extensions` (0700, non-symlink, owned by
  the user) with the server's own `--install-extension --force --extensions-dir`, skipped when
  `extensions.json` already lists that version. Only then does it stop (on a port change) or
  adopt, and it spawns with `--extensions-dir` and an env whose `PATH` includes Tower's Node
  directory. A failure refuses the start transactionally; a missing embedded vsix only warns.
  Adopting a live server never kills it; `restartRequired` flags a server that predates the
  current binary, sidebar, or extensions dir, and the CLI prints the restart hint. Subprocess
  bounds live beside the floor, and the CLI's request timeout (`IDE_START_BUDGET_MS`) is derived
  from them.
- **Serialization**: one non-reentrant promise-chain lock (`withIdeLock`) wraps only the entry
  points (the `/api/ide` POST and DELETE, and the respawn body of `ensureIdeServerLive`, which
  boot reconcile reaches). Inner unlocked bodies call each other freely, so spawn-calls-stop and
  respawn-calls-spawn cannot deadlock.
- **Floor coupling**: `IDE_SERVER_MIN_VERSION` is test-tied to the sidebar's `engines.vscode`
  minimum, which follows its own policy (it tracks the VS Code base Cursor bundles), so an
  engines bump forces a floor bump and can retire older published servers.

## System-Wide Patterns

Cross-cutting concerns that appear throughout the codebase:

### Error Handling

**Pattern**: Fail fast, never silently fallback.

- Errors propagate up to the CLI entry point
- Each command catches and formats errors for user display
- No silent failures - if something can't complete, it throws
- Exit codes: 0 = success, 1 = error

**Example** (`packages/codev/src/commands/*.ts`):
```typescript
try {
  await performAction();
} catch (error) {
  console.error(`[error] ${error.message}`);
  process.exit(1);
}
```

### Logging

**Pattern**: Minimal, prefixed output.

- `[info]` - Normal operation messages
- `[warn]` - Non-fatal issues
- `[error]` - Fatal errors
- No log files - all output to stdout/stderr
- No log levels or verbosity flags (yet)

### Configuration Loading

**Precedence** (highest to lowest):
1. CLI arguments (`--port`, `--architect-cmd`, etc.)
2. Config file (`.codev/config.json`); for a started agent's command and harness, its launch record instead (Spec 2178)
3. Embedded defaults in code

**Config file location**: `.codev/config.json` (project root, project-level)

### State Persistence

**Pattern**: SQLite for all persisted structured state. Deliberate exception: harness-reported agent state (Spec 1595) is held in Tower's memory only and never persisted, so no report can outlive the Tower process that received it (see Agent State under Agent Farm Internals). One narrow exception (Spec 2410, R5.5): for a Codex agent, which has no launch session Codev knows, Tower writes the last reported session id and record path, and nothing else, to `conversation_record` (migration 36), keyed by the agent's terminal and bound to that terminal's process as `terminal_sessions` records it (its shellper's pid, else its own, and the start time). A row is used only while that is still the terminal's process; a row for another process is deleted when it is read, and the sweep after Tower's reconcile deletes rows whose terminal no longer records that process (`servers/conversation/remembered-record.ts`). Only the conversation view reads it, and it holds no state the overview or `afx status` serve.

- `.agent-farm/state.db` - Builder/util state (local, per-project)
- `~/.agent-farm/global.db` - Global workspace/session registry (cross-project)
- `codev/projects/<id>/status.yaml` - Active project state (managed by porch)
- GitHub Issues - Project tracking (source of truth, Spec 0126)

### Template Processing

**Pattern**: Double-brace placeholder replacement.

- `{{PROJECT_NAME}}` - Replaced with project name during init/adopt
- Simple string replacement, no complex templating engine
- Applied to CLAUDE.md, AGENTS.md, and similar files

## Governance Docs (Hot/Cold Tiers)

Spec 987 split the two governance docs into a **hot/cold** two-tier model so durable wisdom is consumed at decision time, not just written:

- **COLD** — `arch.md` and `lessons-learned.md`: full, on-demand reference archives (this file is the cold arch doc). Grepped/read for depth; may hold spec-narrow recipes.
- **HOT** — `arch-critical.md` and `lessons-critical.md`: tiny, hard-capped (≈10 entries + a ≤12-topic "consult when…" map of the cold doc, ≤35 lines). **Always injected** into context two ways:
  - **porch builders** — `buildHotTierContext()` in `packages/codev/src/commands/porch/prompts.ts` resolves the hot files via the runtime four-tier resolver (`resolveCodevFile`) and prepends them to *every* phase prompt.
  - **interactive sessions** — a generated managed block (`packages/codev/src/lib/managed-block.ts`, delimited by `<!-- BEGIN/END CODEV HOT CONTEXT -->`) is written into `CLAUDE.md`/`AGENTS.md` at `codev init`/`update` time (non-clobbering; preserves user content).

Hot files are materialized into projects by `copyHotTierDefaults` (wired into init/adopt/update) and resolve from the skeleton at tier-4 until a project curates its own. The cold files are likewise bootstrapped on init/adopt/update by `copyColdTierDefaults`, which copies minimal placeholder starters from the skeleton's `templates/{arch,lessons-learned}.starter.md` into `codev/resources/{arch,lessons-learned}.md` (issue #1012) — distinct from the rich `templates/{arch,lessons-learned}.md` reference templates, which are a manual-`cp` opt-in and are never auto-copied. Both materializers are skip-existing, so a project's curated copy is never overwritten; the cold files are registered as protected user data in `templates.ts`. Producers **route** new facts/lessons by tier at review time (see the review prompts); MAINTAIN + the `update-arch-docs` skill police the hot caps, displacement (demote to cold when full), and cold-doc map accuracy. The cap is load-bearing: it is what keeps the hot tier cheap enough to inject everywhere.

**First population on an existing codebase (Spec 1797).** `codev bootstrap-docs` (`packages/codev/src/commands/bootstrap-docs.ts`) drafts the four files from the code and the git history (which the agent explores itself, read-only, as the skill directs) by launching the configured agent interactively in the `update-arch-docs` skill's **bootstrap mode** (`codev-skeleton/templates/bootstrap-docs-prompt.md`). The prompt names the project's installed skill when that copy is identical to the package's version, and inlines the packaged skill text otherwise (missing, edited or older copy, or the prompt-file fallback). Eligibility is per file and lives in `packages/codev/src/lib/governance-bootstrap.ts`, the single definition shared by `bootstrap-docs`, `adopt` (which offers the pass after its conflict-merge session exits; never under `-y`) and `update` (one-line hint): a file is a placeholder only if every non-blank line appears in a shipped starter **and** a starter marker remains; anything else is curated and read as input, never rewritten. The same module holds the mechanical validator (section-scoped hot cap, map → real cold `## ` section, leftover slots/markers, empty sections) that also backs `hot-tier.test.ts`. The CLI cannot sandbox an interactive agent, so the guarantee is **detect-and-report**: `packages/codev/src/lib/tree-snapshot.ts` (the core promoted out of consult's tree tripwire) snapshots tracked/untracked-not-ignored paths, HEAD and the index before and after, and any change outside the eligible files exits non-zero; nothing is reverted, staged or committed. The launch goes through the optional `HarnessProvider.buildInteractiveTaskLaunch` capability (claude/codex only, positive identification; anything else gets the prompt-file fallback at `.consult/bootstrap-docs/prompt.md`). Drafts are then reviewed by a 3-way `consult` whose outputs land in `.consult/bootstrap-docs/`.

**Skill refresh on update (#1811).** `codev update` refreshes the shipped provider skills through `packages/codev/src/lib/skill-refresh.ts`: a skill directory whose content hash matches a version Codev shipped is unedited and is replaced; anything else is the user's and gets `<file>.codev-new` copies that join update's merge session, on every update while it differs (the CLAUDE.md treatment). The shipped versions live in the generated `packages/codev/src/lib/shipped-skill-hashes.ts` (git history plus the working tree, from `packages/codev/scripts/generate-shipped-skill-hashes.mts`); a test fails when a shipped skill changes without regenerating it. `adopt` and `init` still only add missing skills. CLAUDE.md and AGENTS.md get the same treatment (#1985) from the sibling generated `shipped-root-doc-hashes.ts`, written by the same script: each template version is hashed with LF line endings, the managed block emptied and the project name on its heading (line 1, the only place any version carries it) put back to the placeholder. A doc whose hash is listed is rewritten as `init` writes it for the name its heading carries. `scaffold.ts` `rootDocHashForm` is the one normaliser that the generator and `update` share.

## Troubleshooting

See the [Quick Tracing Guide](#quick-tracing-guide) for debugging entry points.

Additional issues:
- **Tests hanging**: Install `coreutils` on macOS (`brew install coreutils`)
- **Permission errors**: `chmod -R u+w /tmp/codev-test.*`
- **Agent not found**: Claude Code uses `.claude/agents/`, other tools use `codev/agents/`

## Maintenance

See [MAINTAIN protocol](../protocols/maintain/protocol.md) for codebase hygiene and documentation sync procedures.

---

**Last Updated**: 2026-04-17
**Version**: v3.0.0-rc.9 (Pre-release)
**Changes**: Pre-v3.0.0 MAINTAIN run (0007): directory tree refresh, protocol list update, removed unused http-proxy dependency. See CHANGELOG.md for version history.
