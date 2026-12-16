# aspir-2410 — Conversation view for Codex agents

## Context
Issue #2410, the owner's request: Codex agents get the conversation view Claude Code agents have.
Spec 2136 R15 sets the check first: (1) a record, (2) asks answerable from outside, (3) turn state.
No Baked Decisions section in the issue.

Architect's rules for this work (2026-12-16): Codex's public source and docs read on the web only
(no clone, no download); never launch codex, never read `~/.codex`; a check against a real session
is asked for separately, naming exactly what would be run or read. One line to the architect when
the spec, then the plan, is written and consulted (they read the spec before I build). Whole-suite
runs one at a time among the architect's builders: ask, wait for "go". If too large for one PR,
propose reading first, sending second.

## Specify — what the code says (2026-12-16)
- The view is Claude-only at: `stream.ts` (hello `not-claude-code`), `entries-route.ts`,
  `live/tracker.ts` (turn start from the lifecycle reporter), `tower.ts` (`isClaudeCodeTerminal`,
  interrupt watch), the input channel (`composer.ts` reads the box with `CLAUDE_PROFILE`), and the
  page (`AgentPane.tsx`: `harness === 'claude'`).
- Per-harness parts of reading: record location + containment (`record-location.ts`,
  `session-record.ts`), line → entry (`allowlist.ts`), the version a line names (`raw.version`),
  the contract-version list. The reader itself (lines, cursors, identity, tail) is generic JSONL.
- Codex today: no `session` capability (no pinning, no resume), no lifecycle reporter, so Tower
  holds **no turn state** for a Codex agent (only liveness). Messages reach Codex through the
  render gate with `CODEX_PROFILE`.
- Spec 2093 already reads Codex rollouts (`session-tokens/codex.ts`, `quota/codex-quota.ts`):
  `$CODEX_HOME` or `~/.codex`, `sessions/YYYY/MM/DD/rollout-*.jsonl`, `session_meta.cwd` on line 1.

## Specify — the R15 check (2026-12-16)
Read on the web from `openai/codex` main (commit 93fa3c4, release 0.178.0) and learn.chatgpt.com docs;
nothing launched, downloaded, or read under `~/.codex`. A research sub-agent swept the source; the
load-bearing claims were re-checked by separate page fetches (hooks docs, `rollout/src/policy.rs`, history line types,
`tui/src/cli.rs`, features, hook discovery and trust).
- (1) record: holds. Two history modes (legacy / paginated, paginated the default for new threads);
  the person's prompt is its own event, injected context lives in `response_item` messages.
- (2) asks from outside: a `PermissionRequest` hook that decides hides Codex's own dialog, so no.
  Asks stay in the terminal; an async hook can say one waits.
- (3) turn state: holds through hooks (and turn events in the record).
- Tie: no pinning flag; directory discovery can't be made safe. Hooks give `session_id` +
  `transcript_path`, but under the default shared daemon they run with the daemon's env, so the
  reporter needs `--no-daemon` to know its agent. Non-managed hooks need one trust in `/hooks`.
- Spec proposes: reading in this project, sending from the page as the next issue (architect's
  suggestion). Open questions for the architect: Q1 `--no-daemon`, Q2 trust route, Q3 the split.
