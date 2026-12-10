# Plan 2125 — iteration 1 rebuttals

Codex asked for changes and Claude commented; both accepted the sequencing. Every REQUEST_CHANGES
point was taken, and every comment was taken except two optional cuts, declined with reasons
below. The plan at this commit carries the changes. Its last section, "Plan review, iteration 1",
lists them too.

## Codex (REQUEST_CHANGES)

| Point | Change |
|---|---|
| A forged cursor cannot be refused without integrity protection | Phase 7, "Cursor": a binary record with an HMAC-SHA-256 tag (16 bytes), keyed by 32 random bytes kept in `global.db` (`peer_settings.read_cursor_key`, phase 2). The key is made once with `INSERT … ON CONFLICT DO NOTHING` and read back. A cursor still verifies after a restart. Forged, unparsable, wrong read or filter, or over 10 minutes old (stale): `malformed`. Tests: forged byte, another key, stale by injected clock, filter mismatch, and a cursor made before a reopen accepted after it |
| The prefix fallback could skip an unchanged workspace | Phase 7, "Resume": when the named workspace is gone, the page resumes at the first path not less than the stored prefix. Every later workspace has a greater path, so nothing unchanged is skipped; only already-sent workspaces sharing the prefix can be resent. `joinReadPages` makes a resent workspace (neither `continued` nor `restarted`) replace the one held, and keys inner entries, so nothing is doubled. Unit test with two workspaces sharing a prefix |
| `afx peer coordinator deny` lacks terminal confirmation | Phase 4: at a terminal, `deny` asks for confirmation; a yes sends `humanApproved: true` and records the answer; anything else changes nothing. Off a terminal, the flag records it; without the flag, access is removed and the reminder stays. Acceptance criterion and tests in `coordinator-consent.test.ts` and `peer-commands.test.ts` |
| Counted (flood) rows lose the read fields | Phase 3: the aggregate key and row gain `query_what` and `admitted_by`, so a minute of rate-limited reads stays apart from discovery and mail. A counted row's `answer_size` is null; older counted rows read with both fields null. Test in `peer-records.test.ts`, criterion in phase 5 |
| Two listing calls contradict "one listing call per connect" | Phase 4: stated plainly. Connect makes one call in the CLI process. The running Tower makes one after each `auth_ok` stating a relay, so it learns of a coordinator named later. That is two in all for a connect whose tunnel comes up. The criterion counts both by the stand-in's per-route counter |
| The e2e command is path-sensitive | Conventions: `(cd packages/codev && pnpm build && npx vitest run --config vitest.e2e.config.ts <files>)` |

## Claude (COMMENT)

| Point | Change |
|---|---|
| 1. `rebuildTable` cannot set `subject`/`capability`/`registration` | Phase 2: the three columns carry DDL defaults (`'tower'`, `'mail'`, `''`) in `PEER_SCHEMA`. The helper copies shared columns, the new ones take the defaults, and a fresh install equals an upgraded one. The `peer_grants_v22` temporary name and the empty indexes argument are noted |
| 2. `towerRegister` rewrites `http://127.0.0.1` to https | Phase 4, adjacent fix: the exemption is widened from `localhost` to every loopback host, by the contract's existing `isSecureCloudTransport` rule. Non-loopback `http://` is still rewritten. Unit test, criterion, risk row, named in the PR |
| 3. `settlesWithin` is private; discovery → receiver would cycle | Phase 5: moved to a new neutral `peer/deadline.ts` imported by both |
| 4. Read-envelope typing unspecified | Phase 5: `PeerReadPage` lives in `peer-reads.ts`, not as a `PeerAnswer` variant. Phase 6: `readAnswerBody`/`classifyRelayAnswer` branch on `expect`; the `addresses` branch is unchanged; `ClassifiedAnswer` gains a read variant. Criterion: discovery reads exactly as before |
| 5. `every-architect` worded ambiguously | Phase 2: stated literally: `recipient.kind === 'architect'` and `world.architectsOf(recipient.workspacePath).includes(recipient.name)`, no workspace comparison |
| 6. Terminal `deny` | As codex's point above |
| 7. Local `afx site --workspace` read shape | Phase 6, "JSON shapes": local `--workspace` without `--tower` prints the narrowed `site` read in the remote shape; bare local `--json` unchanged. Criterion and `site-commands.test.ts` cases |
| 8. Split phase 5 | Done at the suggested seam: phase 5 (receiving side, one page; an oversized read is refused with the existing `too-large` until paging), phase 6 (asking side and commands, one page), phase 7 (pages and cursors, both halves). Docs and walkthrough become phase 8 |
| `busy` has two meanings | Phase 5: readers choose the list by outcome; `afx peer log` words them differently; acceptance line and test |
| `RECEIVER_REFUSAL_REASONS`, `PEER_GRANT_SCOPES` hand-maintained | Named in phases 5 and 2, plus a convention: every widened type updates its array in the same commit, with a test |
| `encodeDiscoveryAnswer` baseline | Noted in phase 5 |
| Phases leave `--read` inert | Convention "Intermediate states": stated, and each commit message names what is inert |
| `site`-read agents as inner entries | Kept; the reviewer confirmed the reading. The "flagged for reviewers" note and its risk row are removed |

## Declined

| Point | Why |
|---|---|
| Cut the long-path cursor: leave a workspace unlisted if its path does not fit the cursor whole | The spec lists every workspace whose path is up to 1 024 bytes and counts only longer ones in `unlisted`. A 512-character cursor cannot hold a 1 024-byte path, so this rule would leave out workspaces the spec lists. The scheme is simpler now: every cursor holds a hash and a prefix, with no split between short and long paths, and the resume rule never skips |
| Fold `peer_coordinator_changes` into `peer_records` | Kept as its own table, as the reviewer leaned: the log interleave is cleaner, and it stays clear of the counted rows' key index |
