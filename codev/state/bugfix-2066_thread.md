# bugfix-2066 thread

Issue #2066: an architect on its first launch (Claude Code, no stored conversation) does not
come back after its harness is killed once a message has been said; Tower respawns with the
same `--session-id`, which Claude refuses.

## Investigate (2026-12-03)

Root cause read from the code, matches the issue:

- `resolveArchitectLaunch` (`servers/tower-utils.ts`) fresh branch returns
  `--session-id <new>`; both launch sites (`launchInstance` main, `addArchitect` siblings in
  `servers/tower-instances.ts`) hand those args to `createSession`.
- `setupAutoRestart` (`terminal/session-manager.ts`) failing-exit path respawns with
  `session.options.args` unchanged. Only a resumed launch gets a `crashLoopFallback`; nothing
  swaps a fresh launch's args to `--resume`.
- `buildArchitectReconnectRestartOptions` rebakes with `--resume` after a Tower restart, so the
  fault lasts only until then.

Neighbours checked:

- Other harnesses: only `CLAUDE_HARNESS` has a `session` capability. Codex has none (architect
  launches carry no session id, so a respawn is a plain fresh launch, nothing to refuse).
  OpenCode is refused as an architect. Custom harnesses (`buildCustomHarnessProvider`) get no
  `session`. So only Claude is affected.
- Builders: the bash launch loop (`buildSessionLaunchLoop`, `commands/spawn-worktree.ts`)
  switches to `--resume $codev_session_id` on any unnatural exit, so a killed builder harness
  resumes. Not the same defect.
- Site Manager (`servers/site-manager.ts`, Spec 2041): same shape as the architect —
  `resolveSiteManagerLaunch` fresh branch pins `--session-id`, `crashLoopFallbackFor` only on a
  resume. Expect the same defect; to confirm on the isolated Tower.

### Reproduced (isolated Tower, port 4791, own agent-farm dir and socket dir; Claude Code 2.1.336)

- Architect `main`, first launch: `claude --session-id 3b7976f2… --append-system-prompt …`.
  Accepted folder trust, `afx send architect "Reply with the single word OK…"`, Claude answered,
  `3b7976f2….jsonl` appeared. `kill -9` on the harness only.
- Tower log: SIGKILL exit (code 0 + signal, failing path), then 50 × `exited (code=1)` at ~2.15 s
  intervals, then `exhausted max restarts (50); giving up` 108 s after the kill. Terminal log:
  `Error: Session ID 3b7976f2… is already in use.` on every restart.
- Site Manager, same steps (`afx send manager …`, kill): same refusal,
  `Error: Session ID 8ff7dde2… is already in use.` Confirmed same defect; fixing it here too
  (same mechanism, same subsystem).

### Fix design

- `session-manager.ts`: new optional `crashRelaunch` factory (shape of `freshLaunch`), called on
  every failing exit *before* the crash-loop check, so a #1149 fallback applied on that exit
  still wins. Returns new args/env or null (keep current args). Carried across reconnect.
- The factory reads the conversation id from the architect row, not from a closure over the
  launch id: the row is already the documented "identity a later crash recovers" — the #1264
  clean-exit rerun and the #1149 fallback both persist their new id there. A closure over the
  launch id would resume the conversation the user quit after a clean-exit rerun.
- Resume only when `sessionIsOwned` (the existing `verifyOwnership` check) confirms the
  conversation file; else null, so `--session-id <id>` is reused as now.
- Wired at `launchInstance` (main), `addArchitect` (siblings), `buildArchitectReconnectRestartOptions`
  (after a Tower restart a clean-exit rerun pins a new `--session-id`, so it needs it too), and
  the Site Manager's launch and restart options (reads the `site_manager` record).

## Fix (2026-12-03)

- Implemented as designed above: `CrashRelaunch` in `session-manager.ts`, `buildArchitectCrashRelaunch`
  in `tower-utils.ts` (wired at main, siblings and the reconnect restart options),
  `crashRelaunchFor` in `site-manager.ts` (launch and restart options). Resume-args building is
  shared with the launch-time resume (`architectResumeLaunch`, SM `resumeLaunch`).
- Architect added scope mid-fix (issue comment): `encodeClaudeProjectDir`'s POSIX branch replaced
  only `/` and `.`. Measured with claude 2.1.336 under an isolated HOME (an unauthenticated
  `claude -p … --session-id <id>` still writes `<id>.jsonl`, so no API calls): NFC first; every
  UTF-16 code unit outside `[A-Za-z0-9]` → `-` (emoji → `--`); over 200 chars → first 200 +
  `-` + base36(|hash*31+unit, int32|) of the NFC path; exactly 200 kept whole. One rule on every
  platform now. Tests pin the literal folder names the binary wrote; a hash miss reads as "no
  stored conversation" (tested).
- Role-on-resume: explicitly out of scope (architect).
- Residual not fixed: after a Tower restart, if the row's conversation had no file, the reconnect
  bake mints `--session-id N` without persisting N; a crash after talking in N would still be
  refused. Persisting N would instead lose a conversation held by the reconnected child. Left
  as is; named in the PR.
