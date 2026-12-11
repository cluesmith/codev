# arch-critical.md — Always-On System-Shape Facts (HOT tier)

<!-- HOT tier: capped facts + a bounded map of arch.md. Always injected into every porch
phase prompt and into CLAUDE.md/AGENTS.md. CAP: <=10 facts, <=12 map topics, <=35 lines.
To add a fact, DEMOTE a weaker one into arch.md (displacement). MAINTAIN polices the cap
and keeps the map in sync with arch.md's top-level sections. See codev/resources/arch.md. -->

## Critical facts (consult before deciding)
- Framework files resolve at RUNTIME via the four-tier chain (.codev/ → codev/ → cache → skeleton); they are NOT copied into projects. Don't wire features to "scaffold copies it."
- Governance docs are two-tier (Spec 987): HOT arch-critical.md/lessons-critical.md are capped + always-injected; COLD arch.md/lessons-learned.md are reference. Route new facts/lessons by tier; never grow a hot file past its cap (demote to cold).
- Two trees: codev/ = our instance, codev-skeleton/ = the template shipped to adopters. Mirror every framework change in BOTH.
- Porch is a pure planner: it emits task JSON, Claude Code executes. Never hand-edit status.yaml.
- State lives in a single user-global ~/.agent-farm/global.db (Issue #1118 retired the per-workspace state.db; architect/builders keyed by workspace_path, and a NULL workspace_path is machine scope, the Machine Manager or a machine shell (Specs 2041, 2225): readers must filter or branch on it, and on its type, never treat it as a workspace; on Windows that key is always `workspaceKey()`'s canonical spelling, see arch.md Platform Layer); one Tower on port 4100. Never modify state by hand. Exception: harness-reported agent state (Spec 1595) is Tower-memory only, never global.db.
- Worktrees in .builders/ are Agent-Farm-managed — never delete manually: `afx cleanup` removes a finished one (PR merged, nothing to lose, nothing running, no hold; Spec 1448) and keeps anything else naming why — a reason to read, not to force past; `afx hold` protects one. Run afx from the main workspace root only.
- Server/client isolation (#1189): codev-core (server) and codev-sdk (client) never import each other; both import only codev-types. The sdk is environment-agnostic (no node:*/vscode/direct fetch outside its /node adapter; zero runtime deps) — boundary tests on both sides enforce this in CI.
- `afx send` is inbox-first (Spec 1313): persist to global.db first, then deliver only onto a render-gate-verified empty prompt. Any new message writer routes through the inbox+gate — never write a PTY directly, never force-inject. Response: `delivered` | `held`+reason. Every message writer also takes the per-terminal `submitToSession` lock (#1365); lock order is per-agent → per-terminal, never the reverse. Only a HUMAN at the line holds messages (#1664): for an app carrying `GateProfile.queuesInputMidTurn` (all three today — claude/codex measured, agy by owner ruling) the gate waits on the COMPOSER REGION's stability, not the recipient's output (`busy:composer-redraw` is the residual). An app without it keeps the #1573 whole-screen settle. The INPUT half is untouched (#1473): `PtySession.write()`'s `inputSeq` + a 300ms settle hold a keystroke (`busy:recent-input`), with terminal REPLIES (DA/DSR/CPR/…) stripped from that signal server-side (`terminal-replies.ts`), signal-only, never from the PTY write.
- Human gates are per protocol (each phase's `gate` in protocol.json; SPIR: spec-approval, plan-approval, pr, verify-approval). Only a human decides one: the architect relays it, the builder runs `porch approve <id> <gate> --a-human-explicitly-approved-this`.
- Nothing a merge needs is written after it (Spec 1229). Porch's records reach the base only inside the PR: final record first, then a merge task bound to that head; SPIR/ASPIR verify before the merge. Merged, closed and deployed are read from the forge, never stored in status.yaml, and every reader judges a gate by its PR's forge state. Porch never commits on a base branch.

## Map of arch.md (consult when…)
- Invariants & Constraints — touching state, ports, worktrees, or anything "MUST remain true."
- Installation Architecture — touching init/adopt/update or the four-tier resolver.
- Agent Farm Internals — changing spawn, Tower, terminals, or inter-agent messaging.
- Repository Dual Nature — before editing any framework file (codev/ vs skeleton).
- Core Components — locating where logic lives or wiring a new module.
- Key Design Decisions — before reversing a design choice (the "why").
- System-Wide Patterns — adding cross-cutting behavior.
- Integration Points — crossing a subsystem or process boundary.
- Monorepo Structure — adding a package or build wiring.
- Technology Stack — choosing or upgrading a dependency.
- VS Code Extension — changing sidebar views, commands, or keybindings.
- Glossary — when a term is unfamiliar.
