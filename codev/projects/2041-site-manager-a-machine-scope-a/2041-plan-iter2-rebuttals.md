# Plan 2041 — iteration 2 rebuttal

Codex asked for changes and claude commented. Every point was checked against the code and
accepted; none is disputed, and none touches the shape the owner approved.

## Codex (REQUEST_CHANGES)

1. **Shared contracts not in the types package or the sdk.** Confirmed: the sdk's `TowerStatus`
   carries only `instances`. `SiteManagerState` (phase 4), `SiteStatus` (phase 6) and the
   address-book slot (phase 5) now go into `packages/types/src/` and are exported from its
   index. `TowerStatus` gains `siteManager?`, and `TowerClient` gains typed methods for the new
   routes. The CLI and the pane use them, and each phase has a contract test.
2. **Harness-check refresh lifecycle not wired.** Accepted. `tower-server.ts` starts the
   refresher after `listen` without awaiting it. It runs on an unref'd 10-minute timer that keeps
   the last result when a check fails, and shutdown clears the timer. The route only reads the
   cache. A fake-timer test covers all of it.
3. **The hot tier's `global.db` fact would go stale.** Confirmed (`arch-critical.md`, line 14).
   Phase 11 revises that fact in place to cover machine-scope NULL rows. No line is added, so
   the cap holds.

## Claude (COMMENT)

1. **`/pane/*` would 401 locally.** Confirmed: `isPublicRoute` (`utils/server-utils.ts:157`)
   gates every keyless GET, and a `<script>` tag cannot send the key. The tunnel stamps the key,
   so the proxy test alone would miss this. `isPublicRoute` now allows keyless GET of exactly
   the two pane files, and nothing else under `/pane/`. A local keyless route test covers it,
   and a risk row was added.
2. **Prefix branch, not a table key.** Accepted. `/pane/` is a prefix branch beside
   `/workspace/`.
3. **The pane's CSS.** Accepted, as two files rather than CSS inlined into the JS, which would
   need a build plugin. Exactly two named files: phase 10 adds the `<link>` and the `<script>`,
   and the pane-missing path tolerates both 404s.
4. **Tunnel metadata and `/api/terminals`.** Confirmed: `tower-tunnel.ts` lists every
   `listSessions()` entry, with `workspacePath: ''` for unknown terminals. Both now leave the
   Site Manager's terminal out; it is reached through `terminalId`. Phase 1 audits these, phase 3
   excludes it, and an assertion runs before and after a restart. If the real cloud proxy needs
   that metadata to route the pane's socket, it goes to the architect first.
5. **`registerKnownWorkspace`.** Accepted. It is named in phases 1 and 3, with an assertion that
   `known_workspaces` gains no NULL or empty row.
6. **Tower's harness-check root.** Confirmed (`doctor.ts:979` falls back to `process.cwd()`).
   Tower passes `os.homedir()`, so only machine config applies. The functions that move are
   named, spawning stays on `commandLaunch().spawn`, and "signed in" means the harness CLI's own
   login.
7. **Null mirror.** Confirmed (`mailbox-wiring.ts:190`). It counts as not yet ready, with a test.
8. **`address.test.ts` pins the reserved names.** Confirmed (line 274). Phase 2 updates it.
9. **`/api/site-manager/*` reachable through the proxy.** Recorded in the plan as deliberate, so
   that a later change does not block it.
