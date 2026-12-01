# pir-2037 thread

## Plan (2026-12-02)
- Read Codex 0.167.0 source: a Windows CreateProcess rejection happens before the exec Begin event, so a blind run likely emits ZERO command_execution items (indistinguishable from a spec review by item count). Detection rule therefore keys on review type too: impl/phase/pr/integration must run >=1 command; any review with rejected-and-none-ran fails.
- No-VERDICT -> COMMENT (#1033, d2b93ba90) recommended as follow-up, not this change.
- Windows default sandbox `unelevated` (no admin) is provisional until verified on a Windows host; I have none.

## Plan revision 1 (architect amendments, 2026-12-02)
- Measured from ~/.codex/sessions (3,500 consult sessions on this Mac): 0 healthy zero-command code reviews in ~2,200; all 53 zero-command sessions are broken runs with no verdict. Codex rollouts record CommandExecution items, a cheap source for this kind of question.
- pr/integration prompts do NOT inline the diff (path on disk), so they must read; `phase` inlines it and is excluded (porch never uses --type phase).
- Tie-breaker for the zero-zero case: `codex sandbox` read with the lane's overrides (works read-only on macOS 0.167.0; Windows parity unverified, fallback = type rule).
- Docs sweep covers the four consult SKILL.md copies plus hash regen.

## Implement (2026-12-02)
- Plan approved by the owner (relayed by main), recorded with porch approve.
- Surprise: `codex sandbox -C <dir>` in 0.167.0 requires `--permission-profile`; the probe now passes `-P :read-only` explicitly (also keeps the user's default_permissions out of what the probe tests). Verified for real on macOS: read ok, write refused.
- Probe picks a non-dotfile at the workspace root first (avoid touching .env).
- Doctor check implemented (Windows only) reusing the lane's binary + probe.
- Windows script at scripts/windows/pir-2037-verify.ps1; could not syntax-check it here (no pwsh on this Mac).
- A real `consult -m codex --protocol spir --type impl --project-id 2037` on this Mac ran 17 commands, 0 rejected, and its review caught two real bugs, both fixed: (1) the Windows script's impl review needs builder context, so the clone must sit at `.builders\pir-2037` (verified with a local clone at that path); (2) the config scan counted an INACTIVE profile's `[profiles.x.windows]` as a selection, which would withhold the default; now only the active `profile = "x"` counts.
- `--issue 2037` with --type impl in this repo resolved to an unrelated old PR (#635); `--project-id 2037` (bare numeric for PIR) is the reliable form.
- dev-approval pending: needs the owner's Windows run of scripts/windows/pir-2037-verify.ps1.

## Review phase (2026-12-02)
- PR #2039. Integration review: 6 items fixed; the Windows CI sandbox probe showed `codex sandbox` reads with NO selection (and refuses a write), so it does not mirror a review. Architect ruling (b): on Windows a zero-command code review fails on the type rule, no probe.
- Owner's Windows script run (Codex 0.167.0): no selection → 0 command_execution items (source reading confirmed); default unelevated → review ran 1 command, write refused; test switch off → impl review fails with no file; user selection wins. `unelevated` no longer provisional.
- Lesson: tests that do not force the platform seam fail on a real Windows runner, and a /windows/i assertion matches the runner's own Node path.
