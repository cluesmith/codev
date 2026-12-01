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
