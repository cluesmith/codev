# Changelog

All notable changes to the Codev project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

For detailed release notes, see [docs/releases/](docs/releases/).

## [Unreleased]

### Added (Spec 2104 — Move a workspace to another machine)

- **`afx workspace export [workspace]`**: writes one `0600` archive of a workspace: its folder (`.git`, builder worktrees and gitignored state included; ignored dependency and build folders, untracked credential files and untracked `.env*` left out and named, `--include-env` and `--exclude <pattern>` to change that), Tower's `known_workspaces`, `architect`, `builders` and `cron_tasks` rows without runtime columns, and each agent's Claude Code sessions, chosen per session by the `cwd` they record. Never terminal sessions, peer state, held messages, the Machine Manager, cloud settings, the local key or the machine id. Works on a running workspace; changes nothing on the source.
- **`afx workspace import <archive> [--dry-run]`**: puts the workspace at the same absolute path with its rows and conversations, after checking every archive entry and row; never overwrites anything, and a failure removes exactly what it wrote. Architects resume their carried conversations at `afx workspace start`; builders are registered and stopped until `afx spawn <issue> --resume`.
- **A copy until `afx workspace cutover`**: an imported workspace is labelled `copy of <tower> · not cut over` (CLI, `copyOf` in Tower's API and `afx workspace list --json`, the dashboard), its cron tasks are held, each architect is told it is a copy and to cancel scheduled tasks that must not run on the new machine, `afx spawn --resume` warns about a builder's original, and a send to a stopped imported builder is refused (`STOPPED_IMPORTED`). Cutover clears the label, releases the cron hold, runs each `@startup` task once and prints the command to stop the original; Codev never touches the original.
- **Trust offer**: the source's Claude Code folder-trust decisions travel and are re-applied only on a yes typed in a terminal, at import or the next `afx workspace start`, with what trusting each folder lets run (MCP servers, hooks) shown first.
- **Sign-in before agents (#2102)**: Tower does not start the Machine Manager or an architect whose identified harness reports signed out, says `not signed in` with the sign-in command on every surface, and starts it within a minute of the sign-in; `afx spawn` refuses for a signed-out builder harness. An agent whose command names no known harness starts as before, with a note that its sign-in was not checked.
- **First-run screens named (#2047)**: an agent stopped at Claude Code's folder-trust, onboarding, bypass-permissions or sign-in screen is shown as waiting for that answer in `afx status`, `afx manager status`, `afx machine`, the Machine Manager's pane and held-message reasons.
- New state: the `workspace_imports` table and an `imported_from` column on `architect` and `builders` (`global.db` migration v26).

### Added (Spec 786 — Multi-architect lifecycle, persistence, and UX)

- **`afx workspace remove-architect <name>`**: first-class CLI to evict a sibling architect. Refuses to remove `main`. Removing an architect with in-flight builders proceeds; those builders fall back to `main` routing.
- **Dashboard close-button on sibling architect tabs**: clicking the X opens a confirmation modal that lists any in-flight builders this architect spawned (informational; remove proceeds regardless). The active tab falls back to `main` when the removed sibling was active.
- **VSCode "Architects" expandable tree**: replaces the singleton "Open Architect" entry. One child per architect; click → opens that architect's terminal in its own VSCode terminal slot. Right-click a sibling → "Remove Architect" with modal confirmation. `main` gets no remove option.
- **Identity preservation on shellper auto-restart**: when an architect's claude process exits and shellper restarts it, the new process receives `CODEV_ARCHITECT_NAME=<name>` so builders spawned afterward retain affinity to the right architect. Closes the silent regression in Spec 755 v1.
- **Graceful-restart persistence for siblings**: sibling architects now survive both `afx workspace stop` + `afx workspace start` AND `afx tower stop` + start. Both paths were broken pre-Spec-786 because the cascaded exit handlers indiscriminately deleted the `state.db.architect` rows during shutdown. Crash recovery (Tower process killed without graceful shutdown — `terminal_sessions` rows survive and `reconcileTerminalSessions()` reconnects on startup) was already working; the matrix is now complete.
- **Per-architect surface enumeration**: Tower `/status` API returns one terminal entry per architect (with `architectName`, `pid`, `port`, `terminalId` fields). `afx status` lists ALL architects by name + PID + terminal id. The pre-786 Spec 755 v1 "single Architect entry" collapse is removed.
- **Reserved-name validation**: `validateArchitectName` rejects `'main'` (was previously rejected by collision only).
- **#764 mobile-solo-architect label fix**: when N=1, the dashboard tab label is `'Architect'` (pre-#762 behaviour). When N>1, labels use the architect name.

### Changed (Spec 786)

- **`afx workspace stop` no longer wipes the architect registry**: the CLI command now calls `clearRuntime()` (new function) instead of `clearState()`. `clearState()` is preserved for callers that want the full wipe (uninstall / nuke flows). The Tower-side `handleWorkspaceStopAll` route also remains a full wipe.
- **Tower `/status` API contract extension**: terminal entries now carry optional `architectName`, `pid`, `port`, `terminalId` fields when `type === 'architect'`. Backward-compatible (older clients ignore unknown fields).
- **`DashboardState.architects`**: `loadState()` now populates the `architects` collection (was previously a placeholder). Sorted `main`-first. The scalar `state.architect` shim points at `architects[0]` for backward compat.

### Breaking-ish change

- Callers of `afx workspace stop` that depended on the architect registry being wiped should switch to `afx workspace stop-all` (full wipe) or call `clearState()` directly. The new graceful-stop semantics are the documented design; the old wipe-on-stop behaviour was an accident of Spec 755's incomplete persistence story.

## [2.0.6] - 2026-02-16 "Hagia Sophia"

Major stabilization release with project management rework, shellper reliability improvements, and multi-agent consultation metrics.

### Added
- **GitHub Issues as source of truth** (Spec 0126): Projects tracked via GitHub Issues instead of `projectlist.md`
- **Unified Work view**: Dashboard overview, builder status, and backlog in a single view
- **Shellper multi-client connections** (Spec 0118): Multiple clients can connect to the same session
- **`afx attach` terminal mode**: Direct shellper socket connection
- **Codex SDK integration** (Spec 0120): Replaces CLI subprocess with OpenAI SDK
- **Rebuttal-based review** (Spec 0121): Consultation reviews support iterative rebuttals
- **Consultation metrics** (Spec 0115): SQLite-backed MetricsDB with `consult stats` subcommand
- **Messaging infrastructure** (Spec 0110): `afx send` command with WebSocket message bus
- **Shellper debug logging** (Spec 0113): Stderr capture bridge and session event logging
- **Tower async handlers** (Spec 0127): Workspace creation/adoption and git status converted to async

### Changed
- **`afx spawn` CLI reworked**: Positional arg + `--protocol` flag replaces old `-p`/`--issue` syntax

### Fixed
- Shellper resource leakage with periodic cleanup (Spec 0116)
- Shellper reconnect on Tower restart (Spec 0122)
- Test suite consolidation: removed ~285 redundant tests (Spec 0124)
- Terminal size defaults (200x50 → 80x24)
- Orphaned shellper/consult process cleanup (#341)
- Builder discovery filtering (#326), notification timing (#335)
- Dashboard mobile fixes: tab bar scrolling (#285), annotator positioning (#286)
- Fullscreen shells (#296), terminal responsiveness (#313)
- Duplicate gate notifications (#319, #315)

## [2.0.3] - 2026-02-15 "Hagia Sophia"

### Added
- **Porch gate notifications** (Spec 0108): Push-based `afx send` from porch replaces poll-based gate watcher
- **Tunnel keepalive** (Spec 0109): WebSocket ping/pong heartbeat for silent connection drop recovery

### Changed
- **Workspace rename** (Spec 0112): "project" → "workspace" across Tower, CLI, dashboard, and database

### Removed
- Dead vanilla dashboard templates (Spec 0111): -4,614 lines
- codev-hq package, hq-connector, unused utilities (#277): -2,928 lines

### Fixed
- `codev init`/`codev adopt` role file copying (#266)
- PrismJS/marked/DOMPurify bundled locally to avoid CSP blocks (#269)
- Architect terminal lost on Tower restart (#274)

## [2.0.2] - 2026-02-14 "Hagia Sophia"

### Changed
- Always show cloud connect dialog for preference review before connecting

## [2.0.1] - 2026-02-14 "Hagia Sophia"

### Fixed
- Cloud tunnel disconnect after initial registration

## [2.0.0] - 2026-02-14 "Hagia Sophia"

Complete rearchitecture: custom terminal manager, Tower decomposition, cloud connectivity, and mobile dashboard.

### Added
- **Shellper session manager**: Custom PTY manager replaces tmux — no external dependencies
- **Tower Cloud Connect**: Register Tower with codevos.ai from web UI
- **Mobile-ready dashboard**: Full terminal access from phone and tablet with touch support
- **Porch protocol orchestrator**: State-machine-driven protocol execution with gates and multi-agent consultation
- **EXPERIMENT protocol**: Disciplined experimentation with hypothesis-driven development
- **MAINTAIN protocol**: Codebase maintenance with soft-delete and documentation sync
- **Consult v2 CLI**: `consult --prompt` for general queries, `--protocol` for reviews, `stats` subcommand

### Changed
- **Tower server decomposition**: Monolithic handler split into focused modules (routes, instances, terminals, tunnel, utils, websocket)
- **Single daemon architecture**: One Tower process manages all projects
- **SQLite state management**: Replaced JSON files (`state.json`, `ports.json`) with SQLite databases

### Removed
- tmux dependency (replaced by Shellper)
- ttyd dependency (replaced by xterm.js + WebSocket)
- JSON state files (replaced by SQLite)

## [1.6.0] - 2026-01-07 "Gothic"

### Added
- **BUGFIX protocol**: GitHub issue-driven bug fixes with `afx spawn --issue 42`
- **Release candidate workflow**: RC tags published to `@next` npm tag
- **Tower subcommands**: `afx tower start/stop/status`
- **Create File button** in dashboard with path traversal protection

### Changed
- Smart close confirmation for already-exited shells
- Enhanced skeleton completeness in `codev adopt`

### Fixed
- Symlink path traversal vulnerability in create file API
- config.json overwritten during `codev update`
- Orphan cleanup only killing architect sessions with dead PIDs

## [1.5.8] - 2025-12-28

### Fixed
- Session rename timing with proper tmux send-keys
- "Already running" case showing correct dashboard port
- Missing projectId in builder tabs (remote mode)
- SSH error messages showing actual error details

## [1.5.4] - 2025-12-28 "Florence"

### Fixed
- Login shell for remote commands (bash -l for PATH sourcing)
- Passwordless SSH detection with setup instructions
- `--port` flag correctly controls dashboard port
- Version mismatch warnings for remote CLI

## [1.5.3] - 2025-12-28 "Florence"

### Fixed
- Remote port detection using `net.createServer()` for reliability

## [1.5.2] - 2025-12-28 "Florence"

### Added
- **Secure remote access** via SSH tunneling with `afx start --remote user@host`
- Reverse proxy for terminal traffic routing

### Changed
- `afx stop` detects and kills orphaned processes

### Deprecated
- `--allow-insecure-remote` flag (use `afx start --remote` instead)

## [1.4.3] - 2025-12-17

### Fixed
- Port 5000 blocklist for macOS AirPlay Receiver conflict
- Port gap recycling for efficient port reuse
- Clipboard test paths after dashboard modularization

## [1.4.0] - 2025-12-15 "Eichler"

### Added
- **Dashboard tab overhaul**: Three-column layout (project status, tabs, file browser)
- **Tips & Tricks** documentation page
- **Consult types refactor**: Dedicated prompts for each review stage

### Changed
- Dynamic version from package.json instead of hardcoded

### Removed
- `codev eject` command

## [1.3.0] - 2025-12-13 "Doric"

### Added
- `codev generate-image` command for AI image generation
- **File browser** in dashboard with tree navigation
- Image/video viewing support in `afx open`
- **RELEASE protocol** for standardized release process

### Removed
- `afx tower` command (use `codev tower` instead; later reversed in v1.6.0)
- Legacy `agent-farm/` directory

## [1.2.0] - 2025-12-11 "Cordoba"

### Added
- **Cheatsheet**: Comprehensive quick-reference guide
- **Context hierarchy** conceptual model
- `codev import` command for AI-assisted protocol imports

### Changed
- Dashboard UX polish (clickable title, TICK badges, projectlist polling)

### Removed
- codev-updater agent
- spider-protocol-updater agent

## [1.1.0] - 2025-12-08 "Bauhaus"

### Added
- **Unified CLI package** (`@cluesmith/codev`) with three commands: `codev`, `afx`, `consult`
- New `codev` subcommands: `init`, `adopt`, `doctor`, `update`, `tower`
- **TICK protocol**: Amendment workflow for lightweight spec modifications
- Architect-mediated PR reviews with improved consultation efficiency

### Changed
- All tools unified into single npm package

## [1.0.0] - 2025-12-05 "Alhambra"

First stable release with full architect-builder workflow.

### Added
- **Tower Dashboard** (`afx tower`): Centralized view of all agent-farm instances
- **Consult Tool**: Unified CLI for multi-agent consultation (Gemini, Codex, Claude)
- **Flexible builder spawning** (`afx spawn`): Five spawn modes
- **Send instructions to builder** (`afx send`): Architect-to-builder communication
- **Annotation editor**: Edit files inline from dashboard
- **Tab bar status indicators**: Color dots showing working/idle/error states
- **Multi-instance support**: Directory-aware dashboard titles
- **Tutorial mode** (`afx tutorial`): Interactive onboarding
- **Cleanup protocol**: Four phases (AUDIT → PRUNE → VALIDATE → SYNC)

### Changed
- Single TypeScript implementation replaces bash scripts
- Templates read from `codev/templates/` at runtime

### Removed
- Bash architect scripts
- `npx agent-farm` command
- `codev/builders.md` state tracking

## [0.2.0] - 2025-12-03 "Foundation"

Initial release establishing core infrastructure.

### Added
- BATS-based test framework
- Architect-builder pattern with git worktrees
- TypeScript CLI (`agent-farm`)
- Split-pane dashboard
- Terminal file click to open annotation viewer

---

[Unreleased]: https://github.com/cluesmith/codev/compare/v2.0.6...HEAD
[2.0.6]: https://github.com/cluesmith/codev/compare/v2.0.3...v2.0.6
[2.0.3]: https://github.com/cluesmith/codev/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/cluesmith/codev/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/cluesmith/codev/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/cluesmith/codev/compare/v1.6.0...v2.0.0
[1.6.0]: https://github.com/cluesmith/codev/compare/v1.5.8...v1.6.0
[1.5.8]: https://github.com/cluesmith/codev/compare/v1.5.4...v1.5.8
[1.5.4]: https://github.com/cluesmith/codev/compare/v1.5.3...v1.5.4
[1.5.3]: https://github.com/cluesmith/codev/compare/v1.5.2...v1.5.3
[1.5.2]: https://github.com/cluesmith/codev/compare/v1.4.3...v1.5.2
[1.4.3]: https://github.com/cluesmith/codev/compare/v1.4.0...v1.4.3
[1.4.0]: https://github.com/cluesmith/codev/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/cluesmith/codev/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/cluesmith/codev/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/cluesmith/codev/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/cluesmith/codev/compare/v0.2.0...v1.0.0
[0.2.0]: https://github.com/cluesmith/codev/releases/tag/v0.2.0
