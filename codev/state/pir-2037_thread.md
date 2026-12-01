# pir-2037 thread

## Plan (2026-12-02)
- Read Codex 0.167.0 source: a Windows CreateProcess rejection happens before the exec Begin event, so a blind run likely emits ZERO command_execution items (indistinguishable from a spec review by item count). Detection rule therefore keys on review type too: impl/phase/pr/integration must run >=1 command; any review with rejected-and-none-ran fails.
- No-VERDICT -> COMMENT (#1033, d2b93ba90) recommended as follow-up, not this change.
- Windows default sandbox `unelevated` (no admin) is provisional until verified on a Windows host; I have none.
