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

## 2026-12-16: spec reviewed, architect's read, plan

- Spec consulted (codex, claude: both REQUEST_CHANGES); every point answered in the rebuttal, spec revised.
- Issue #1796 (the Codex lifecycle reporter, open, PIR) is the reporter half of this project; Spec 1595
  measured on Codex 0.162.1 that `-c hooks.<Event>` hooks fire and see the launch environment.
- From Codex's source (read on the web): an untrusted or changed hook makes Codex stop at start-up on
  "Hooks need review" and wait for a key, every start (`tui/src/startup_hooks_review.rs`). Declaring
  hooks before the person trusts them would park every unattended Codex builder. Trust is kept per
  declaration (key: layer + event + place; hash of the declaration, not of the script it runs).
  `SessionStart` fires at the first turn, not at launch; `SessionEnd` at shutdown, with or without a turn.
  A quiet hook leaves no line in Codex's screen (`history_cell/hook_cell.rs`).
- Architect read the spec. Confirmed D1 (with "--no-daemon only together with the hooks"), D2, D3.
  Asked for: (1) no stall at start-up from untrusted hooks; (2) after a Tower restart, the last session
  id and record path of a Codex agent remembered, bound to its terminal's process (their decision,
  narrowing Spec 1595's memory-only rule for these two values); (3) an early check of the risky Codex
  assumptions before the reporter is built.
- Answers in the spec: hooks declared only once a trust mark shows Codex ran exactly these declarations
  (written by the reporter from a hook Codex ran; asked for once with `afx codex-reporter`, D4, name
  open); restart memory in a new global.db table (migration 36); early check as R12, real-session check
  renumbered R13.
- Plan: 7 phases. Seam and record reading first (may be built once the plan is consulted); page and
  restart memory on the architect's word; reporter and launch after the early check.

## 2026-12-16 19:31Z: architect's word on the plan

- Build now: seam, record reading, the page, the restart memory (phases 1–4). Reporter and launch
  (phases 5–6) wait for the early check.
- D4 confirmed; the command is named `afx codex-view` (with `--off`), the architect's choice: the
  start-up card and the help use that name (spec and plan still say `afx codex-reporter`: rename when
  touched).
- Migration 36 is mine (no other open branch adds a schema step); if main has one at merge, take the next.
- Early check before the owner as main-362: `run` (README as written, step 5's model call included),
  `mine` (owner's own Codex home, no sign-in, trust entries left), `hold`. Start nothing, not even
  `codex --version`, before the architect passes on the word. README additions: (1) never accept an
  update; stop and tell the architect at any unexpected screen; (2) sign-in first and alone, send the
  link and code at once; never print, copy or read the scratch home's sign-in file; (3) before `rm -rf`,
  check S is the full scratch path created and no check Codex runs; (4) for `mine`: CODEX_HOME unset,
  skip step 2 and the logout, read only S/out.txt and the first line of step 5's one record file; list
  the trust entries' names from what Codex shows, without opening its configuration file.
