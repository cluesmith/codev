# spir-2104 thread — afx workspace export / import

## 2026-12-08 — Specify

- Spawned strict SPIR; third project of the review trial (one spec round, one plan round, no
  per-step code review). The architect wrote `.codev/config.local.json` and
  `.codev/protocols/spir/protocol.json` on purpose; untracked, not to be committed or touched.
- Read the architect's brief on #2104 and the linked issues (#2102, #2047, #2108, #2106, #1723,
  #1620). No prior export/import work in PRs, issues or history.
- Findings that shaped the spec:
  - Resume depends on the transcript existing under `~/.claude/projects/<encoded path>`; without it
    `main` silently starts fresh (id overwritten) and sibling architect rows are **deleted** on
    start. So import must land conversations before rows.
  - `afx workspace stop` deletes builder rows; a stopped workspace exports none (worktrees still
    travel).
  - The cron scheduler fires tasks of every registered workspace, running or not: a copy would
    double-fire crons without a hold.
  - Only Claude Code resumes in Codev; Codex/OpenCode start fresh; Gemini harness retired.
  - Peer relay carries 48 KiB text messages only — the reason #2106 is argued out as its own
    project.
- Device-code shape for headless connect sent to the architect; the service side agreed it with
  changes (no `reauth` in step 1; expiresIn 900, interval 5; userCode format; 429/Retry-After;
  invalid_request; token lives 10 min; 404 until the service ships). Written into the spec as the
  contract; tell the architect before changing any field.
- Two owner questions put, not decided: Q1 trust/onboarding flags (T1–T4), Q2 which side is live
  at cutover (L1–L4).
