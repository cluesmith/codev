# Builder Thread: air-2451

## Implement

Implementing Issue #2451: `afx machine --all-towers`, `afx machine agents --all-towers`, `afx machine attention --all-towers` (plus its alias `decisions`), and `afx machine quota --all-towers` (building on PR #2456, which deferred `--all-towers` on quota to #2451).

### Key design choices

- **Types (`packages/types/src/afx-json.ts`, re-exported from `packages/types/src/index.ts`)**: Added `ALL_TOWERS_READ_OUTCOMES`, `AllTowersReadOutcome`, `AllTowersTowerReadJson`, and `AllTowersReadJson` beside the other afx JSON contracts.
- **SDK (`packages/sdk/src/tower-client.ts`)**: Attached the structured `refusal` (`readRemoteRefusal(result.errorBody)`) to `getPeerRead` `REMOTE_REFUSED` failures, matching `getPeerShow`, so the CLI classifies refusals and failures from Tower's wire codes rather than fragile prose parsing.
- **CLI & command (`packages/codev/src/agent-farm/cli.ts`, `commands/machine.ts`, `commands/machine-render.ts`)**:
  - Added `--all-towers` to `machine`, `machine agents`, `machine attention`/`decisions`, and `machine quota`, rejecting combinations with `--tower` (and continuing to reject `--workspace` on `quota`).
  - Updated `runMachine` so errors under `--json` emit `{"error": …}` via `printJsonError` with `process.exitCode = 1` (flushing stdout before exit).
  - Takes the account's Towers from `GET /api/peer/towers` (`requireTowerListing`), failing with exit 1 only when the listing itself could not be read (Tower down, older Tower without `/api/peer/towers`, not connected, deregistered, or never listed).
  - Reads this Tower first locally (reusing the exact single-Tower fetch/shaping helpers so `read` matches single-Tower `--json`) and each other Tower sorted by name with bounded worker-pool concurrency (`ALL_TOWERS_CONCURRENCY = 4`).
  - Short-circuits Towers listed offline (`!online` on a current listing) directly to `not-connected` without waiting on a relay call or timeout; also maps wire `tower-offline` and `not-connected` refusals to `not-connected`.
  - Classifies peer/cloud/this-tower refusals (`refused`, preserving the exact remedy command named by the refusal) and transient/transport/incomplete errors (`failed`), catching per-Tower errors so one Tower never hides another's answer.
  - Text renderer (`renderAllTowersRead`) prints one block per Tower (this Tower first, then by name), with any unread Tower on a single line including its outcome, reason, and remedy.
- **Docs**: Documented `--all-towers` in `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`, `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`, `codev/resources/commands/agent-farm.md`, and `codev-skeleton/resources/commands/agent-farm.md`, and regenerated `packages/codev/src/lib/shipped-skill-hashes.ts`.

## PR #2464 & CMAP

- Build and full unit suites passed under `porch done 2451` (implement phase).
- Opened PR #2464 and ran CMAP: `codex` APPROVE (high confidence, no issues), `claude` APPROVE (high confidence, non-blocking suggestions).
- Addressed Claude's feedback: added an integration test driving real `Sender.read()` wire refusals directly through `GET /api/peer/read` so template changes in `sender.ts` cannot silently break remedy extraction; matched `Connect over https: with:` in `splitRemedy`; clarified the `busy` vs `rate-limited` taxonomy comment in `machine.ts`, the `refused` doc in `afx-json.ts` (including missing `--workspace`), and the current-vs-stale listing caveat in `agent-farm.md` (both trees).
- Ready to signal the `pr` gate and wait for human approval.
- Architect review requested adding a machine-readable `code` field on each Tower entry (`RemoteReasonCode | AllTowersLocalCode | (string & {}) | null`, with `ALL_TOWERS_LOCAL_CODES = ['incomplete', 'older-tower', 'tower-down']`, `null` on `outcome: 'read'`). Added to `@cluesmith/codev-types`, `machine.ts`, docs in both trees, skill hashes, and asserted across mixed-outcomes and real-`Sender` tests.

## Approved; last entry before the merge

- All 11/11 CI checks passed on head `5b93edc7b`; built gate head cleanly (`uncommitted: false`).
- Owner approved PR #2464 on head `5b93edc7b846e04d581ac24c16c7b72fd350d0b7`; architect relayed approval.
- Approving the `pr` gate in porch, letting porch write and push its final record, waiting for `codev check pr 2464` to report `CLEAR` on that head, and merging via `--merge --admin --match-head-commit`.
