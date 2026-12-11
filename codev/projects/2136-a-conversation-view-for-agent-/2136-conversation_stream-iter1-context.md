### Scope of this review (written by the builder)

This review covers plan phase 3, `conversation_stream`: commit 8b5eda8a9 (`git show 8b5eda8a9`).
It adds, under
`packages/codev/src/agent-farm/servers/conversation/`:

- `agents.ts`: the agent behind a dashboard terminal (kind, id, store key, harness by the mailbox's own
  identification `resolveProfileForSession`, working directory, launch session read lazily), remembered
  5 s per terminal.
- `session-record.ts`: the one function both routes use to pick the current session (served, else launch)
  and its record (reported path under R3.1's check, else where resume looks; refusals counted).
- `stream.ts`: `GET api/conversation/{terminalId}/stream` (R13.1): every `hello`, session following,
  `?after=` reconnects, reset, misfit, state, ping, the setting turned off mid-stream, a cap of 64 streams.
- `entries-route.ts`: `GET api/conversation/{terminalId}/entries?before=&limit=` (R13.2).
- `counters.ts`, `claude-contract-versions.ts`, and `tower.ts` (the Tower wiring, made on first use).

Plus: the routes in `tower-routes.ts` (`handleWorkspaceRoutes`), `harness` on `/api/state`'s architects
and builders while the setting is on, `stopConversationView()` at Tower shutdown, `resizeCount` in
`PtySessionInfo` (`terminal/pty-session.ts`), and counted opens and reads in `record-reader.ts`.
Tests: `conversation/__tests__/stream.test.ts` (in process, real store and reader, served over HTTP),
`conversation/__tests__/agents.test.ts`, `terminal/__tests__/pty-session-resize.test.ts`, and
`agent-farm/__tests__/spec-2136-stream.e2e.test.ts` (scratch Tower; passes locally, 7 tests, 15 s).

**Please also review commit c2d47f9ab** (`git show c2d47f9ab`). It is phase 2's last commit, made after
phase 2's third and final review round; porch closed phase 2 at its iteration ceiling, so no reviewer has
seen it. It makes a `tool_result` block without `content` a misfit (measured: every tool result in this
workspace's records carries one), and lets only a window (read from the tail) learn the reader's
`version`, never a page back. Findings on it belong in this review.

**Additions to the wire contract made in this phase** (additive, in `packages/types`):

- `session` also carries `verified` and `version` for the session's record, since a record found after
  `hello`, or a new session, may name another Claude Code version than `hello` knew.
- `ConversationEntriesPage` carries `misfit` when the page read an entry Tower could not fit, so paging
  back reports a misfit as the stream does.
- A record that cannot be read (or a launch session that cannot be read) sends
  `misfit { reason: 'record-unreadable' }` and ends the stream, with a warning in Tower's log that names
  an error code only. It is never shown as an empty conversation.
- The entries route's errors: 403 `SETTING_OFF`; 404 `NOT_FOUND`, `NOT_AN_AGENT`, `NOT_CLAUDE_CODE`;
  400 `MISSING_CURSOR`, `INVALID_CURSOR`, `INVALID_LIMIT`; 409 `CURSOR_STALE`; 500 `RECORD_UNREADABLE`.

**Choices the plan left open:** `harness` is filled in `handleWorkspaceState` only (the plan named
`/api/state`; `/api/overview` is unchanged); `resizeCount` counts every committed resize, a same-size one
included, since each reaches the process; a reconnect by cursor whose reader has read no line yet sends
`hello` without `version` (the page keeps what it had for the same session).
