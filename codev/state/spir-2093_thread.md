# spir-2093 thread: Tower page, an informative Overview

## 2026-12-05: Specify

Read the Overview code (`apps/web/src/site/`), Tower's site reads (`site-status.ts`,
`site-reads.ts`), the harness checks, and the harnesses' own records, read-only and structure only
(no figures copied anywhere; no codex launched; agy conversation DBs opened `immutable=1`, an idle
one only).

Findings that shaped the spec:

- **Claude quota is not available to a program outside a session.** Only a status-line command
  inside a live session gets `rate_limits` (docs). Transcripts record a limit only when one is hit
  (`rate_limit_info`, `status: rejected`). Plan comes from `claude auth status --json`
  (`subscriptionType`, already parsed by `claude-cli.ts`).
- **Codex quota is available**, as of its last model call: every `token_count` line in a rollout
  carries `rate_limits` (plan, windows, used %, resets_at). Its token totals are cumulative per
  file (difference them; repeated events then cost nothing).
- **Gemini (agy) keeps conversations as SQLite + undocumented protobuf**: tokens and quota not
  readable. Its only live sign-in check is a model call; the consult lane caches the verdict in
  `~/.cache/codev/agy-auth.json`, which Tower can show with its age.
- **Claude transcripts repeat usage across lines of one `message.id`**: count once per id. Files
  are huge (single files past 100 MB): reads must be incremental, start at the window via binary
  search, and run off the request path.
- **Owner's time**: chose Tower's live-client input path (`handleUserInput`, every terminal client
  goes through it) over the transcript method: harness-neutral, no banner-exclusion list, counts
  typing into builder terminals too. Mailbox deliveries never take that path. Persisted per
  6-minute block in a new `global.db` table, 25 h.
- **Privacy**: usage served on a new read only (`GET /api/site/overview`), not `/api/site` (which
  feeds `afx site` and so the Site Manager's model context); withheld through Codev Cloud's tunnel
  by default (Tower's tunnel client always stamps `x-codev-tunnel-proxy`). Flagged for the owner.
- The dashboard's **Team** tab (Spec 587) is a different feature: not renamed.
- `recharts` is already a dashboard dependency, but the pane bundle is one script: hand-drawn SVG
  chart instead.

Open for the owner at spec approval: withhold through the cloud (default yes); Claude quota relay
via status line (default deferred); stopped workspaces with activity shown in the table (default
yes).
